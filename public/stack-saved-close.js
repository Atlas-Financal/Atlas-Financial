'use strict';
/* The Budget (Stack) page's saved-close drawing. A pay period that has closed shows its saved close, not a rebuild from
   today's plan; the Stack shell (stack-shell.js) calls savedBudgetCloseHtml for it. These functions were in plan.js,
   the previous page's script, and are what the Stack page uses from it. Moved unchanged (C1 S7,
   docs/C1_TEST_DISPOSITIONS.md); a native Stack saved-close view replaces them in a later change. */

const est = s => `<span class="est">≈ ${s}</span>`;

function paydayGlanceCashNote(alloc, liveOverlay) {
  const asOf = alloc && (alloc.cashBasis && alloc.cashBasis.asOf || alloc.asOf);
  return glanceUpdatedNote(asOf, liveOverlay);
}


// The retained picture's own time (its complete cohort), household time zone.

// The retained picture's own time (its complete cohort), household time zone.
function retainedPictureTime(retained) {
  return retained && typeof retained.observedAt === 'string' && Number.isFinite(Date.parse(retained.observedAt))
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(retained.observedAt))
    : null;
}

function latestCompleteRefreshNote(liveOverlay) {
  const retained = liveOverlay?.retainedRefresh;
  if (!retained) return null;
  const time = retainedPictureTime(retained) || 'date/time unavailable';
  return `Latest complete refresh: ${time}. Dated plan, not current balances. Current refresh ${retained.attempt?.checkedAt ? 'incomplete' : 'unavailable'}.`;
}

function glanceUpdatedNote(asOf, liveOverlay) {
  if (liveOverlay?.retainedRefresh) {
    // OD-3 (#821, owner 2026-11-11): a dated or retained view is signalled by
    // the small "Last updated" line only, from the same evidence and rule as
    // the Budget footer. The dated-plan note stays only when no such line can
    // be printed, so a dated view is never shown without a freshness line.
    const syncAt = liveOverlay.applied === true ? liveOverlay.currentPeriodActuals?.lastSuccessfulSyncAt : null;
    const updated = typeof syncAt === 'string' && syncAt.includes('T') && Forecast.financialDate(syncAt)
      ? formatCompleteRefreshTime(syncAt) : null;
    return updated ? `Last updated ${updated}` : latestCompleteRefreshNote(liveOverlay);
  }
  const providerDate = providerBalanceDate(liveOverlay);
  if (providerDate) {
    return `Current Balance. Not credit. As of ${fmtDateLong(providerDate)}.`;
  }
  const overlayTrusted = !!(liveOverlay && liveOverlay.applied === true
    && liveOverlay.operatingPlan !== 'unavailable');
  // A trusted overlay with no unique provider cash-observation date must not
  // borrow the Forecast/as-of stamp. That would date an ambiguous balance.
  if (overlayTrusted || !asOf) return 'Current Balance. Not credit.';
  return `Current Balance. Not credit. Updated ${fmtDate(asOf)}.`;
}

function cashGlanceHtml(alloc, liveOverlay, cashNote) {
  const available = alloc && alloc.available != null ? money2(alloc.available) : '—';
  return `<div class="payday-cash" data-payday-cash data-spendable-cash="${available}">
    <span class="operating-amount" data-spendable-cash-amount>${available}</span>
    <p class="operating-note">${cashNote || paydayGlanceCashNote(alloc, liveOverlay)}</p>
  </div>`;
}

function glanceSignedMoney(n) {
  if (n == null || !isFinite(Number(n))) return null;
  const v = Number(n);
  const abs = money2(Math.abs(v));
  if (v > 0) return '+' + abs;
  if (v < 0) return '−' + abs;
  return abs;
}

function glanceMoney(row, kind) {
  if (!row) return null;
  if (kind === 'in' && row.status === 'received') return Forecast.incomeReceivedAmount(row);
  if (row.movement != null && isFinite(Number(row.movement))) return Number(row.movement);
  let raw = null;
  if (kind === 'paid' || kind === 'in' || kind === 'planned') {
    if (row.actual != null) raw = row.actual;
    else if (row.planned != null) raw = row.planned;
    else if (row.amount != null) raw = row.amount;
  } else if (row.remaining != null && Number(row.remaining) > 0) raw = row.remaining;
  else if (row.amount != null && Number(row.amount) > 0) raw = row.amount;
  else if (row.allocated != null && Number(row.allocated) > 0) raw = row.allocated;
  else if (row.planned != null && Number(row.planned) > 0) raw = row.planned;
  else if (row.remaining != null) raw = row.remaining;
  else if (row.amount != null) raw = row.amount;
  else if (row.allocated != null) raw = row.allocated;
  else if (row.planned != null) raw = row.planned;
  if (raw == null || !isFinite(Number(raw))) return null;
  const mag = Math.abs(Number(raw));
  if (kind === 'in') return mag;
  if (kind === 'paid' || kind === 'still-due' || kind === 'planned') return -mag;
  return Number(raw);
}

function glanceLineLabel(row, tag) {
  let name = String(row && row.label || '').replace(/\s+/g, ' ').trim();
  name = name.replace(/\s*\(\s*estimated timing\s*\)/ig, '').trim();
  name = name.replace(/\s*[—–-]\s*[^—–-]*posting unknown\s*$/i, '').trim();
  name = name.replace(/\s*posting unknown\s*/ig, '').trim();
  const bits = [name || (row && row.label) || ''];
  // Forecast still owns payerLabel; default Plan bill rows do not print it.
  if (row && row.needsDate) {
    bits.push(row.dateNote || 'needs confirmation');
  } else {
    // Bill rows print Forecast's scheduled due when it differs from the
    // real occurrence date (row.date). Printing is its only use.
    const printed = row && (row.scheduledDue || row.date);
    if (printed) {
      bits.push(fmtDate(printed));
    }
    if (tag && tag !== 'needs-date') bits.push(tag);
  }
  return bits.join(' · ');
}

function runningLeftoverHtml(amount, trust) {
  const known = amount != null && isFinite(Number(amount));
  // Sign is presentation only: the same Forecast figure, coloured so a
  // negative running balance cannot be mistaken for a positive one.
  const sign = !known ? 'unknown' : Number(amount) < 0 ? 'negative' : 'non-negative';
  const estimated = trust === 'estimated' && known;
  return `<div class="payday-leftover" data-running-leftover data-sign="${sign}"${estimated ? ' data-balance-trust="estimated"' : ''}>
    <span class="operating-amount">${known ? money2(amount) : '—'}</span>
  </div>`;
}

function periodBillLine(row) {
  const kind = row.glanceKind || (row.status === 'in' ? 'in'
    : (row.status === 'PAID' ? 'paid'
      : (row.status === 'planned' || row.status === 'unknown' ? 'planned' : 'still-due')));
  // Forecast published a shortfall (billPaymentState underpaid) on a posted payment: the line reads Partly paid, never plain Paid.
  const partlyPaid = row.status === 'PAID' && row.paymentState === 'partly-paid' && typeof row.shortfall === 'number'
    && row.shortfall > 0 && (row.shortfallTrust === 'calculated' || row.shortfallTrust === 'estimated')
    && row.settlementBasis !== 'schedule-trust-on-due';
  const status = row.status === 'in' ? 'in'
    : partlyPaid ? 'partly paid'
    : row.status === 'PAID' ? 'PAID'
    : row.status === 'planned' ? 'planned'
    : row.status === 'unknown' ? 'unknown'
    : row.status === 'pending' ? 'pending'
    : row.status === 'needs-date' ? 'needs confirmation'
    : row.status === 'in opening' || row.settlement === 'opening' ? 'in opening balance · to confirm'
    : row.status === 'carried' || row.settlement === 'carried' ? 'carried at close'
    : row.settlement === 'unverified' ? 'to confirm'
    : 'still due';
  // Settlement by schedule does not establish a bank payment.
  const tag = status === 'PAID' && row.settlementBasis === 'schedule-trust-on-due'
    ? 'Settled by schedule · payment not observed' : status;
  const amount = glanceSignedMoney(glanceMoney(row, kind));
  const amountTrust = row.displayAmountTrust === undefined
    ? (row.confidence === 'estimated' ? 'estimated' : null) : row.displayAmountTrust;
  // Unknown or unavailable trust never prints a bare figure (same rule as the Bills list).
  const amountText = amount == null ? '—' : ['unknown', 'unavailable'].includes(amountTrust) ? 'Unavailable' : amount;
  if (typeof BillDetail !== 'undefined') {
    // App.data is this render's served packet, also used by renderPlan above.
    // The disclosure only reprints Forecast rows and exact sanitized links.
    return BillDetail.html(row, App.data, {
      label: glanceLineLabel(row, tag),
      amount: amountText, status,
    });
  }
  const dateAttr = row.date && /^\d{4}-\d{2}-\d{2}$/.test(String(row.date))
    ? ` data-bill-date="${row.date}"` : '';
  return `<div class="operating-line" data-period-bill="${escapeHtml(row.id) || ''}" data-bill-status="${status}" data-bill-settlement="${String(row.settlement || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))}"${dateAttr}>
    <span>${escapeHtml(glanceLineLabel(row, tag))}</span><span>${amountText}</span>
  </div>`;
}

function calendarCurrentUnavailableHtml(period) {
  const note = (period && period.operatingPlanNote)
    || 'Current plan unavailable. The dated opening is stale.';
  const dated = period && period.openingKnown && period.opening != null
    ? `<p class="operating-note">Dated balance — not current. ${money2(period.opening)}</p>`
    : '';
  return `<div data-operating-plan="unavailable" data-current-waterfall="unavailable">
    <p class="operating-lead">${escapeHtml(note)}</p>
    ${dated}
  </div>`;
}

function calendarIncomeHtml(period) {
  // The amount the Income headline (Forecast period.available) counted for
  // a row. Forecast's calendarIncomeContribution is the one selector, so
  // every drawer line ties to the headline. A To confirm row counts nothing
  // and prints no figure; a row with no finite amount source stays unknown.
  // Income-confirmation decision (CLAUDE.md rule 17, Grok Bot's answer on
  // #1101): a received row whose receipt Forecast does not qualify (for
  // example an unverified settlement) does not print its observed actual;
  // false keeps main's "Unavailable". Printing it would make the face more
  // certain (owner stop 2) and is not done.
  const PRINT_UNQUALIFIED_RECEIPT_ACTUAL = false;
  const finite = v => v != null && v !== '' && isFinite(Number(v));
  const incomeCountedAmount = row => {
    if (!row || row.toConfirm === true) return null;
    // A received row prints only receipt evidence, never a planned fallback:
    // the qualified receipt, else (per the switch above) its observed
    // actual, else Unavailable.
    if (row.status === 'received') {
      const receipt = Forecast.incomeReceivedAmount(row);
      if (receipt != null) return receipt;
      return PRINT_UNQUALIFIED_RECEIPT_ACTUAL && finite(row.actual)
        ? Forecast.calendarIncomeContribution(row) : null;
    }
    if (!finite(row.actual) && !finite(row.amount) && !finite(row.planned)) return null;
    return Forecast.calendarIncomeContribution(row);
  };
  // A To confirm row counts nothing. It prints its expected amount once, as
  // "To confirm $X", in the row's existing not-relied-upon style.
  // The amount is the row's plan, else the held amount: a receipt held as a
  // possible scheduled payment carries planned 0 and its receipt on amount.
  const toConfirmFace = row => {
    const expected = [row.planned, row.amount]
      .find(v => typeof v === 'number' && Number.isFinite(v) && v !== 0);
    return expected != null ? 'To confirm ' + money2(Math.abs(expected)) : 'To confirm';
  };
  if (period && period.operatingPlanUnavailable) {
    return calendarCurrentUnavailableHtml(period);
  }
  const rows = (period && period.income) || [];
  const named = rows.filter(row => row && row.otherIncome !== true);
  const other = (period && period.otherIncome) || { amount: 0, items: [] };
  const otherItems = Array.isArray(other.items) ? other.items : [];
  // Other income is unobserved when Forecast stamps it so, and also when its
  // amount is a native null: a captured close replays through the history
  // projection, which keeps the amount (null stays null, never 0) but not the
  // stamp. An explicitly null publication is unknown in the same way. Only a
  // number is ever printed as money.
  const otherUnobserved = other.unavailable === true || other.amount === null
    || (!!period && Object.hasOwn(period, 'otherIncome') && period.otherIncome === null);
  if (!named.length && !otherItems.length && !(Number(other.amount) > 0) && !otherUnobserved) {
    return `<div class="payday-period-income" data-calendar-income>
      <p class="operating-lead">No income in this period.</p>
    </div>`;
  }
  const line = (row, extra = '') => {
    const notRelied = row.notReliedUpon === true
      || row.settlement === 'not-relied-upon'
      || row.status === 'unresolved';
    // 2027 payroll trust is the stamp Forecast already put on the row
    // (status, settlement, incomeRegime). Confidence alone is not that
    // stamp, and neither is the selected period date.
    const estimatedTrust = !notRelied && (
      row.status === 'estimated'
      || row.settlement === 'estimated'
      || row.incomeRegime === '2027-estimated'
      || row.depositStatus === 'to-confirm'
    );
    // A scheduled deposit that has not posted reads "to confirm" (planned amount, tagged estimated) once Forecast has
    // held it past its business days. There is no pending status: a pending credit is only the hint printed below.
    const status = notRelied ? 'not relied upon'
      : row.depositStatus === 'to-confirm' ? 'to confirm'
      : estimatedTrust ? 'estimated'
      : row.status === 'received' ? 'received'
      : row.status === 'relied-upon' ? 'relied upon'
      : row.status === 'planned' ? 'planned'
      : row.status === 'unknown' ? 'unknown'
      : row.alreadyInCash ? 'already in balance' : 'arriving';
    const toConfirm = row.toConfirm === true;
    const amount = glanceSignedMoney(incomeCountedAmount(row));
    const cls = row && row.incomeClass;
    const id = String(row && row.id || '');
    const labelText = String(row && row.label || '');
    const daleSalary = cls === 'dale'
      || id === 'payroll'
      || /seaspan|c-?span/i.test(`${id} ${labelText}`);
    const amandaSalary = cls === 'amanda'
      || /amandaSalary|amanda-salary/i.test(id)
      || /amanda salary/i.test(labelText);
    // Budget income display only: Forecast labels and settlement stay on
    // the row; the printed name drops Seaspan / Tennis BC / not-relied copy.
    const displayName = daleSalary ? 'Dale salary'
      : amandaSalary ? 'Amanda salary'
      : glanceLineLabel(row, toConfirm ? '' : notRelied ? 'not relied upon'
        : row.status === 'relied-upon' ? 'relied upon'
        : row.alreadyInCash && row.status !== 'received' ? 'already in balance'
        : status === 'estimated' ? '' : status);
    const statusAttr = notRelied ? 'not-relied-upon'
      : row.depositStatus === 'to-confirm' ? 'to-confirm'
      : row.status === 'relied-upon' ? 'relied-upon'
      : status;
    // Other named receipts already include date/status in glanceLineLabel.
    // Salary names omit that metadata, so print it once beneath the name.
    // A To confirm row states its status once, in the amount column.
    const receiptStatus = toConfirm || status === 'estimated' ? '' : notRelied ? 'deposit not confirmed' : status;
    const receiptDate = (daleSalary || amandaSalary) && row.date
      && /^\d{4}-\d{2}-\d{2}$/.test(String(row.date))
      ? `<time class="budget-receipt-date" datetime="${escapeHtml(row.date)}">${fmtDate(row.date)}${receiptStatus ? ' · ' + receiptStatus : ''}</time>` : '';
    // A pending credit that may be this deposit is a hint only (Grok Bot's ruling): it never changes the status or the tag.
    const pendingHint = row.pendingDepositHint === true
      ? '<span class="budget-receipt-date" data-income-pending-hint>Possible pending deposit</span>' : '';
    const original = row.planned ?? row.amount;
    const originalPlan = row.status === 'received' && typeof original === 'number' && Number.isFinite(original)
      ? `<span class="budget-receipt-date" data-income-original-plan>Original plan ${money2(original)}</span>` : '';
    return `<div class="operating-line" data-period-income="${escapeHtml(row.id) || ''}" data-income-status="${statusAttr}"${extra}>
      <span>${escapeHtml(displayName)}${receiptDate}${pendingHint}${originalPlan}</span><span data-income-line-amount>${toConfirm ? toConfirmFace(row) : amount != null ? amount : row.status === 'received' ? 'Unavailable' : '-'}</span>
    </div>`;
  };
  const namedLines = named.map(row => line(row)).join('');
  const esc = v => String(v == null ? '' : v)
    .replace(/&/g, '\u0026amp;')
    .replace(/</g, '\u0026lt;')
    .replace(/>/g, '\u0026gt;')
    .replace(/"/g, '\u0026quot;');
  const otherAmount = other.amount != null ? Number(other.amount) : 0;
  // Forecast marks Other income unobserved for a completed period the bank
  // data does not cover: it is unknown, never printed as $0.00.
  const otherFace = otherUnobserved ? 'Unavailable' : money2(otherAmount);
  const otherNote = otherUnobserved
    ? '<p class="operating-note" data-other-income-unobserved>Other income is not observed for this period.</p>' : '';
  let otherHtml;
  if (!otherItems.length) {
    otherHtml = `<div class="operating-line" data-other-income data-other-income-amount="${esc(otherFace)}">
      <span>Other income</span><span>${otherFace}</span>
    </div>${otherNote}`;
  } else {
    const itemLines = otherItems.map(row => {
      const recon = Array.isArray(row.recon) ? row.recon : [];
      const tx = recon[0] || {};
      const displayed = String(tx.displayedPayee || row.label || '').trim();
      const original = String(tx.originalMerchant || '').trim();
      const payeeRaw = (typeof DisplayName !== 'undefined' ? DisplayName.displayName(tx, displayed || original) : (displayed || original))
        || (typeof tx.bankDescription === 'string' && tx.bankDescription.trim() ? 'Bank description: ' + tx.bankDescription.trim() : 'Merchant unavailable');
      const isReceived = row.status === 'received';
      // C3: an expectation beside an unlinked receipt is not counted.
      const toConfirm = !isReceived && row.toConfirm === true;
      // A To confirm item states its status once, in the amount column.
      const pending = toConfirm ? ''
        : !isReceived && tx.pending === true
          ? '<span class="other-income-tx-pending">Expected</span>'
          : '';
      const received = isReceived
        ? '<span class="other-income-tx-received">Received</span>'
        : '';
      const dateAttr = row.date ? ` datetime="${esc(row.date)}"` : '';
      const dateText = row.date ? fmtDate(row.date) : '—';
      const idAttr = row.id ? ` data-other-income-item="${esc(row.id)}"` : '';
      const status = isReceived ? 'received'
        : toConfirm ? 'to-confirm'
        : row.status === 'planned' ? 'planned'
        : row.status === 'unknown' ? 'unknown'
        : row.alreadyInCash ? 'already in balance' : 'arriving';
      // Each item prints what the Other income total (and the headline)
      // counted for it: Forecast's contribution selector, never row.amount.
      const receiptAmount = incomeCountedAmount(row);

      return `<li class="other-income-tx"${idAttr} data-income-status="${status}">
        <time${dateAttr}>${esc(dateText)}</time>
        <span class="other-income-tx-payee">${esc(payeeRaw)}${received}${pending}</span>
        <span class="other-income-tx-amount" data-income-line-amount>${toConfirm ? toConfirmFace(row) : receiptAmount != null ? money2(receiptAmount) : 'Unavailable'}</span>
      </li>`;
    }).join('');
    otherHtml = `<div class="other-income-openable" data-other-income>
      <details class="other-income-detail">
        <summary class="other-income-summary">
          <span class="other-income-label">Other income</span>
          <span class="other-income-amount" data-other-income-amount>${otherFace}</span>
        </summary>
        <div class="other-income-breakdown" data-other-income-detail>
          <ul class="other-income-txs">${itemLines}</ul>
          <p class="other-income-tx-total"><span>Total</span><span data-other-income-total>${otherFace}</span></p>
        </div>
      </details>
    </div>${otherNote}`;
  }
  // Closing total is Forecast period.available (Payday balance identity).
  // Kept under the named/other income breakdown, parallel to bills:
  // line items, then a closing total. Do not invent a second calculator
  // field or relabel this as leftover-after-adding-income.
  const payday = period && period.available != null
    ? `<div class="payday-totals">
        <p class="payday-qual payday-total payday-total-strong" data-payday-balance>
          <span>Payday balance</span><span data-payday-balance-amount>${money2(period.available)}</span>
        </p>
      </div>`
    : '';
  return `<div class="payday-period-income" data-calendar-income>
    <div class="operating-lines">${namedLines}${otherHtml}</div>
    ${payday}
  </div>`;
}

function householdBudgetCycleText(period) {
  if (!period) return '';
  if (period.spendingCycle && period.spendingCycle.rangeLabel) {
    return period.spendingCycle.rangeLabel;
  }
  const label = String(period.spendingCycleLabel || '');
  return label.replace(/^Spending cycle:\s*/, '');
}

function householdBudgetMetric(label, amount, opts) {
  const remaining = !!(opts && opts.remaining);
  const cls = remaining
    ? 'household-budget-metric household-budget-remaining'
    : 'household-budget-metric';
  const knownAmount = amount != null && isFinite(Number(amount));
  const value = knownAmount ? money2(amount) : (opts && opts.unavailableText) || '—';
  const recon = opts && Array.isArray(opts.recon) ? opts.recon : null;
  // Rank 18: the To confirm block lists its rows the same way, under its own label.
  if ((label === 'Spent' || (opts && opts.listRows === true)) && recon && recon.length) {
    const esc = v => String(v == null ? '' : v)
      .replace(/&/g, '\u0026amp;')
      .replace(/</g, '\u0026lt;')
      .replace(/>/g, '\u0026gt;')
      .replace(/"/g, '\u0026quot;');
    // Forecast already marks unresolved possible replacement. The page
    // keeps that pending row visible with a possible-duplicate mark: it may
    // be a second real purchase. It does not infer identity from merchant,
    // date, or amount.
    const rowName = (tx, fallback = '') => {
      const displayed = typeof tx.displayedPayee === 'string' ? tx.displayedPayee.trim() : '';
      const original = typeof tx.originalMerchant === 'string' ? tx.originalMerchant.trim() : '';
      const payee = displayed || original;
      // Savings and other evidence lists keep their published item names.
      const payeeRaw = opts.categoryPayee || typeof DisplayName === 'undefined' ? payee : DisplayName.displayName(tx, payee);
      return payeeRaw || fallback;
    };
    const txs = recon.filter(Boolean).slice().sort((a, b) => {
      const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
      if (dateCmp) return dateCmp;
      const labelCmp = rowName(a).localeCompare(rowName(b));
      if (labelCmp) return labelCmp;
      const amtCmp = (Number(a.amount) || 0) - (Number(b.amount) || 0);
      if (amtCmp) return amtCmp;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
    if (!txs.length) {
      return `<div class="${cls}"><dt>${label}</dt><dd>${value}</dd></div>`;
    }
    const lines = txs.map(tx => {
      const unknownName = opts.categoryPayee ? '—' : 'Merchant unavailable';
      const payeeRaw = rowName(tx, typeof tx.bankDescription === 'string' && tx.bankDescription.trim()
        ? 'Bank description: ' + tx.bankDescription.trim() : unknownName);
      const pending = tx.pending === true
        ? '<span class="household-budget-tx-pending">Pending</span>'
        : '';
      const possibleDuplicate = tx.pendingPostedDuplicate === true && tx.pending === true
        ? '<span class="household-budget-tx-pending" data-possible-duplicate>Possible duplicate</span>'
        : '';
      const unexpected = tx.unexpectedStatus === 'cancelled-service-charge'
        ? `<span class="household-budget-tx-alert">Unexpected charge from cancelled service${tx.cancelledServiceLabel ? `: ${esc(tx.cancelledServiceLabel)}` : ''}</span>`
        : '';
      // Display-only (Forecast owns it): the payee identifies a still-due
      // card-paid bill at another amount, so both are counted until confirmed.
      // The withheld-Spent fallback lists raw packet rows, which carry the
      // observer's own pendingPossibleCardPaidBill marker instead.
      const possibleMark = tx.possibleCardPaidBill
        || (tx.pending === true && tx.pendingMatchingCardPaidBill !== true ? tx.pendingPossibleCardPaidBill : null);
      const possibleBill = possibleMark && typeof possibleMark.id === 'string' && possibleMark.id
        ? `<span class="household-budget-tx-alert" data-tx-possible-bill="${esc(possibleMark.id)}">Possibly ${possibleMark.label ? esc(possibleMark.label) : 'a planned bill'} at a new price — to confirm; the bill is still counted too</span>`
        : '';
      // Display-only (Forecast owns the date): a Mortgage-labelled row held To
      // confirm while the plan's earlier mortgage occurrence is still To confirm.
      const mortgageDue = typeof tx.mortgageDueToConfirm === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(tx.mortgageDueToConfirm)
        ? `<span class="household-budget-tx-alert" data-tx-mortgage-due="${esc(tx.mortgageDueToConfirm)}">Mortgage-labelled; the mortgage due ${esc(fmtDate(tx.mortgageDueToConfirm))} is still To confirm</span>`
        : '';
      // Display-only (Forecast owns it; Grok Bot, #1149 conditions 2 and 3): why
      // a Transfer / Payment debit with no proven other side is held To confirm.
      const transferHeld = tx.cardMinimumDisagreement === true
        ? `<span class="household-budget-tx-alert" data-tx-minimum-disagreement>Owner record and ledger link disagree (card or occurrence)</span>`
        : tx.cardMinimumUnknown === true
          ? `<span class="household-budget-tx-alert" data-tx-minimum-unknown>May be a card minimum; the card-minimum record could not be read</span>`
          : '';
      // Display-only (Forecast owns it): linked to one bill but doesn't fit
      // it; counted here once and the bill stays To confirm.
      const misfit = tx.linkedBillMisfit;
      const misfitCheck = misfit && Forecast.LINKED_BILL_MISFIT_CHECKS.includes(misfit.check)
        ? misfit.check : null;
      const billName = label => label ? esc(label) : 'a planned bill';
      // The same one-line note: two bills when the links disagree; the category by name when it was renamed.
      const misfitBills = misfitCheck === 'links disagree' ? `${billName(misfit.label)} and ${billName(misfit.otherLabel)}` : billName(misfit && misfit.label);
      const misfitWhy = misfitCheck === 'category'
        ? (misfit.categoryName ? `category &ldquo;${esc(misfit.categoryName)}&rdquo;`
          : misfit.confirmedCategoryName ? `category &ldquo;${esc(misfit.confirmedCategoryName)}&rdquo; removed` : 'category removed')
        : esc(misfitCheck || '');
      const linkedMisfit = misfitCheck && typeof misfit.id === 'string' && misfit.id
        ? `<span class="household-budget-tx-note" data-tx-linked-misfit="${esc(misfit.id)}">Linked to ${misfitBills} but doesn't fit (${misfitWhy})</span>`
        : '';
      const dateAttr = tx.date ? ` datetime="${esc(tx.date)}"` : '';
      const dateText = tx.date ? fmtDate(tx.date) : '—';
      const idAttr = tx.id ? ` data-tx-id="${esc(tx.id)}"` : '';
      // Forecast owns this marker and its cents. A payment or a similar-looking
      // transaction never lets the renderer infer household purchase coverage.
      const coverage = tx.cardPurchaseCoverage;
      const coverageKnown = coverage && ['awaiting-coverage', 'resolved'].includes(coverage.status)
        && typeof coverage.remaining === 'number' && Number.isFinite(coverage.remaining);
      const coverageState = coverage ? coverageKnown ? coverage.status : 'unconfirmed' : null;
      const cardText = coverageState === 'awaiting-coverage'
        ? `${money2(coverage.remaining)} still to cover`
        : coverageState === 'resolved' ? 'Coverage resolved' : 'Coverage unconfirmed';
      const card = coverageState ? `<span class="household-budget-tx-card"><svg aria-hidden="true" viewBox="0 0 20 16" focusable="false"><rect x="1" y="1" width="18" height="14" rx="2"/><path d="M1 5h18M4 11h4"/></svg>Card purchase${coverage.accountLabel ? ` · ${esc(coverage.accountLabel)}` : ''} · ${esc(cardText)}</span>` : '';
      return `<li class="household-budget-tx${coverageState && coverageState !== 'resolved' ? ' is-card-coverage-open' : ''}"${idAttr}${coverageState ? ` data-card-coverage="${coverageState}"` : ''} data-tx-pending="${tx.pending === true ? 'true' : 'false'}">
        <time${dateAttr}>${esc(dateText)}</time>
        <span class="household-budget-tx-payee">${esc(payeeRaw)}${pending}${possibleDuplicate}${unexpected}${possibleBill}${mortgageDue}${transferHeld}${linkedMisfit}${card}</span>
        <span class="household-budget-tx-amount">${money2(tx.amount)}</span>
      </li>`;
    }).join('');
    const spentId = opts && opts.id ? esc(opts.id) : '';
    const totalLine = knownAmount
      ? `<p class="household-budget-tx-total"><span>Total</span><span data-budget-spent-total="${spentId}">${value}</span></p>`
      : '';
    return `<div class="${cls} household-budget-spent-openable">
      <dt>${label}</dt>
      <dd>
        <details class="household-budget-spent-detail" data-budget-spent="${spentId}">
          <summary class="household-budget-spent-summary">
            <span class="household-budget-spent-label">${label}</span>
            <span class="household-budget-spent-amount">${value}</span>
          </summary>
          <div class="household-budget-breakdown" data-budget-spent-detail>
            <ul class="household-budget-txs">${lines}</ul>
            ${totalLine}
          </div>
        </details>
      </dd>
    </div>`;
  }
  return `<div class="${cls}"><dt>${label}</dt><dd>${value}</dd></div>`;
}

function householdBudgetCategoryHtml(row, opts = {}) {
  if (!row) return '';
  if (row.informational) {
    return paydayBucketRow(
      row.label,
      row.note || 'included in Bills',
      null,
      null,
      { preformatted: true }
    );
  }
  const other = row.otherSpending === true || row.needsConfirmation === true;
  // Completed-period rows retain today's configured targets in sealed native
  // evidence. That is not a dated original plan. Carry the period context into
  // the same node that moves into an individual category/transaction sheet.
  const historicalPlanUnknown = opts.historicalOriginalPlanUnavailable === true;
  // #818: a saved close carries the planned amount in force when its period
  // closed, so that amount prints. What the close did not keep is named on
  // the row (budgetSavedClose), never the whole plan.
  const savedClosePlan = opts.savedClosePlan === true;
  const datedOtherPlan = other && typeof row.targetEffectiveFrom === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(row.targetEffectiveFrom)
    && typeof row.planned === 'number' && Number.isFinite(row.planned);
  const rowEstimated = row.confidence === 'estimated' || row.trust === 'estimated';
  const estimated = (!other || datedOtherPlan) && rowEstimated;
  const name = row.label || '';
  const context = other
    ? (row.note || 'Not yet assigned to a budget category')
    : (!historicalPlanUnknown && row.plannedWeekly != null ? `${money2(row.plannedWeekly)}/week` : '');
  const contextHtml = context
    ? `<p class="household-budget-context">${escapeHtml(context)}</p>` : '';
  const recon = Array.isArray(row.recon) ? row.recon : [];
  const remainingUnavailable = opts.remainingEvidenceIncomplete === true;
  const metrics = [];
  if ((!other && !historicalPlanUnknown || datedOtherPlan) && row.planned != null) {
    if (historicalPlanUnknown) metrics.push(householdBudgetMetric('Configured target', row.planned));
    else metrics.push(householdBudgetMetric('Planned', row.planned));
  }
  if (row.spent != null || recon.length || datedOtherPlan) {
    metrics.push(householdBudgetMetric('Spent', row.spent, { recon, id: row.id, categoryPayee: true, unavailableText: datedOtherPlan ? 'Unavailable' : null }));
  }
  // A row Forecast withholds (remainingTrust 'unavailable', T3 bug hunt 2) keeps its Remaining line, reading Unavailable.
  if ((!other || datedOtherPlan) && !historicalPlanUnknown && (row.remaining != null || datedOtherPlan || row.remainingTrust === 'unavailable')) {
    metrics.push(householdBudgetMetric('Remaining', remainingUnavailable ? null : row.remaining, { remaining: true, unavailableText: datedOtherPlan || remainingUnavailable || row.remainingTrust === 'unavailable' ? 'Unavailable' : null }));
  }
  const kind = other ? 'other' : 'category';
  // The archive keeps no trust word on a category row. Say so beside the
  // amount: an unmarked amount must not read as more certain than it was
  // saved. Only a recognised saved word counts as a tag.
  const savedPlanWords = ['plannedTrust', 'confidence', 'trust'].map(key => row[key]).filter(word => word != null);
  const savedPlanTagged = savedPlanWords.length > 0
    && savedPlanWords.every(word => ['estimated', 'calculated', 'confirmed'].includes(word));
  const savedPlanNote = !savedClosePlan || (other && !datedOtherPlan) ? ''
    : row.planned == null
      ? '<p class="household-budget-context" data-budget-saved-close-plan="amount-not-saved">Planned amount not saved with this close.</p>'
      : savedPlanTagged
        ? '<p class="household-budget-context" data-budget-saved-close-plan="saved">Planned amount saved when this period closed.</p>'
        : '<p class="household-budget-context" data-budget-saved-close-plan="tag-not-saved">Planned amount saved when this period closed.</p>';
  const projected = (!other || datedOtherPlan) && !historicalPlanUnknown && row.projected && row.remaining != null
    ? '<p class="household-budget-context">Projected.</p>' : '';
  const trustAttr = estimated ? ' data-budget-trust="estimated"' : '';
  return `<div class="household-budget-${kind}" data-budget-category="${escapeHtml(row.id) || ''}"${other ? ' data-other-spending' : ''}${trustAttr}>
    <h3 class="household-budget-name">${escapeHtml(name)}</h3>
    ${contextHtml}
    ${historicalPlanUnknown && (!other || datedOtherPlan) ? '<p class="household-budget-context" data-budget-historical-original-plan="unavailable">Historical original plan unavailable.</p>' : ''}${savedPlanNote}
    <dl class="household-budget-metrics">${metrics.join('')}</dl>
    ${remainingUnavailable && opts.remainingEvidenceReason && !historicalPlanUnknown && (!other || datedOtherPlan) ? `<details class="household-budget-remaining-info" data-budget-remaining-info><summary>Info</summary><p>${budgetBrowseEscape(opts.remainingEvidenceReason)}</p></details>` : ''}
    ${projected}
  </div>`;
}

function calendarBudgetHtml(period, liveOverlay, plan, opts = {}) {
  if (period && period.operatingPlanUnavailable) {
    return `<div class="payday-household-budget" data-payday-household-budget>
      ${calendarCurrentUnavailableHtml(period)}
    </div>`;
  }
  const rows = (period && period.householdBudget) || [];
  // Forecast has no original-category-plan snapshot for completed periods,
  // except a saved close (#818), whose rows are the plan at its capture.
  // Context changes presentation only; never rewrite the sealed native rows.
  // Suites load this renderer on its own, so the saved-close rule is spelled
  // here; it is the same rule as budgetSavedClose (locked by
  // test-saved-close-plan-labels.js).
  const completed = period?.timelineRole === 'past' || period?.lookback === true;
  const savedClose = completed && period?.capturedClose?.source === 'period-history';
  const categoryContext = { historicalOriginalPlanUnavailable: completed && !savedClose,
    savedClosePlan: savedClose,
    remainingEvidenceIncomplete: opts.remainingEvidenceIncomplete === true,
    remainingEvidenceReason: opts.remainingEvidenceReason };
  const reserveRule = completed ? ''
    : period && period.householdActualsUnavailable === true
      ? '<p class="operating-note" data-budget-reserve-rule>Reserve calculation: spending for this period is unknown, so each planned category is shown at its plan as a target only. The remainder is unavailable until spending is confirmed.</p>'
      : '';
  const cycleText = householdBudgetCycleText(period);
  const cycle = period && period.cycleUnresolved
      ? `<p class="household-budget-cycle">Spending cycle unavailable. Household Budget reserve is held.</p>`
      : (cycleText ? `<p class="household-budget-cycle">${escapeHtml(cycleText)}</p>` : '');
  // Forecast already owns the payday deduction as period.budgetHold.
  // Print that incumbent value. Do not sum category rows here.
  // budgetHoldTrust is Forecast's stamp when the hold includes the
  // future Other Spend estimate. The page does not infer it.
  const estimatedHold = period && period.budgetHoldTrust === 'estimated';
  const amount = period && period.budgetHold != null
    ? `<span data-household-budget-total-amount>${money2(period.budgetHold)}</span>`
    : '';
  const deductionLabel = completed
    ? 'Completed-period spending deduction' : 'Protective spending reserve';
  const total = amount
    ? `<div class="payday-totals household-budget-total">
      <p class="payday-qual payday-total payday-total-strong" data-household-budget-total${estimatedHold ? ' data-budget-hold-trust="estimated"' : ''}>
        <span>${deductionLabel}</span>
        ${amount}
      </p>
    </div>`
    : '';
  // The reserve is the unchanged Forecast deduction, not actual spending or
  // the original plan. Keep its amount and rule behind an explicit disclosure.
  const reserveInfo = total ? `<details class="household-budget-reserve-info" data-budget-reserve-info>
    <summary>Info: ${escapeHtml(deductionLabel.toLowerCase())}</summary>${total}${reserveRule}
  </details>` : reserveRule;
  if (!rows.length) {
    return `<div class="payday-household-budget" data-payday-household-budget>
      ${cycle}
      <p class="operating-lead">No household budget lines on this plan.</p>
      ${reserveInfo}
    </div>`;
  }
  // Presentation only: when Forecast withheld Spent (`row.spent == null`)
  // and row.recon is empty, list overlay current-period txs in the
  // existing Spent details path. Membership reuses Forecast
  // classifyCurrentPeriodTransaction, householdBudgetSupportingSpendEligible,
  // and skipSplitParent. Do not recompute spent or remaining.
  const overlayPacket = liveOverlay && liveOverlay.currentPeriodActuals;
  const overlayTxs = overlayPacket && Array.isArray(overlayPacket.transactions)
    ? overlayPacket.transactions : [];
  const classify = (typeof Forecast !== 'undefined' && Forecast
    && typeof Forecast.classifyCurrentPeriodTransaction === 'function')
    ? Forecast.classifyCurrentPeriodTransaction : null;
  const eligible = classify && classify.householdBudgetSupportingSpendEligible;
  const skipSplitParent = classify && classify.skipSplitParent;
  const overlayReconForRow = row => {
    if (!row || (Array.isArray(row.recon) && row.recon.length)) {
      return Array.isArray(row.recon) ? row.recon : [];
    }
    // Overlay listing is withheld-Spent only. A published 0 (or any
    // known Spent) is Forecast's figure; do not attach overlay txs.
    if (row.spent != null) {
      return Array.isArray(row.recon) ? row.recon : [];
    }
    if (!period || period.role !== 'active' || !overlayTxs.length) return [];
    const windowStart = (period.spendingCycle && period.spendingCycle.start)
      || period.start || null;
    const through = period.end
      || (period.spendingCycle && period.spendingCycle.end)
      || null;
    const matched = [];
    for (let i = 0; i < overlayTxs.length; i++) {
      const tx = overlayTxs[i];
      if (!tx) continue;
      if (windowStart && tx.date && tx.date < windowStart) continue;
      if (through && tx.date && tx.date > through) continue;
      if (typeof skipSplitParent === 'function' && skipSplitParent(tx, overlayPacket)) {
        continue;
      }
      const amt = Number(tx.amount);
      if (!isFinite(amt) || amt === 0) continue;
      if (classify) {
        const cls = classify(tx, plan, {
          packet: overlayPacket,
          currentPeriodActuals: overlayPacket,
        });
        if (typeof eligible === 'function' && !eligible(cls)) continue;
        if (row.otherSpending === true || row.needsConfirmation === true) {
          if (!(cls && (cls.needsConfirmation || cls.kind === 'unclassified'))) continue;
        } else {
          const catId = cls && (cls.atlasRow || cls.categoryId);
          if (catId !== row.id) continue;
        }
      } else {
        const label = String(tx.categoryLabel || '').trim().toLowerCase();
        if (!label) continue;
        const rowLabel = String(row.label || '').trim().toLowerCase();
        const rowId = String(row.id || '').trim().toLowerCase();
        if (label !== rowLabel && label !== rowId) continue;
      }
      matched.push(tx);
    }
    return matched;
  };
  const blocks = rows.map(row => {
    const recon = overlayReconForRow(row);
    if (recon === row.recon || (Array.isArray(row.recon) && row.recon.length)) {
      return householdBudgetCategoryHtml(row, categoryContext);
    }
    if (!recon.length) return householdBudgetCategoryHtml(row, categoryContext);
    return householdBudgetCategoryHtml(Object.assign({}, row, { recon }), categoryContext);
  }).join('');
  // Savings audit (PR 1): household spending paid from the Savings account.
  // Forecast publishes it on the period for display only: the Savings balance
  // already holds it, so it is not in the reserve, Balance After Deductions,
  // the Bills close or the sweep. Print Forecast's rows; never sum them here.
  // Atlas finding on 89fbdff: incomplete evidence prints Unavailable with the
  // observed amount as a lower bound; pending rows are never called settled.
  function savingsPaidSpendingHtml(period) {
    const paid = period && period.savingsPaidSpending;
    if (!paid || !Array.isArray(paid.recon) || !paid.recon.length) return '';
    const pending = Number(paid.pendingCount) || 0;
    const reflected = pending
      ? `${pending === 1 ? '1 purchase is' : pending + ' purchases are'} still pending, so the Savings balance may not reflect ${pending === 1 ? 'it' : 'them'} yet.`
      : '';
    const incomplete = paid.complete === false
      ? `<p class="household-budget-context" data-budget-savings-paid-incomplete>The total is not published. ${money2(paid.observedTotal)} is observed so far.</p>` : '';
    return `<div class="household-budget-other" data-budget-category="paid-from-savings" data-budget-savings-paid>
      <h3 class="household-budget-name">Paid from Savings</h3>
      ${reflected ? `<p class="household-budget-context">${reflected}</p>` : ''}
      ${incomplete}
      <dl class="household-budget-metrics">${householdBudgetMetric('Spent', paid.total, { recon: paid.recon, id: 'paid-from-savings', unavailableText: 'Unavailable' })}</dl>
    </div>`;
  }
  // Rank 18: a loan/mortgage payment or reversed income no owner claimed.
  // Forecast holds it To confirm, out of every category and Other, and
  // deducts it once as its own Balance After Deductions term. Print
  // Forecast's rows and total; never sum them here.
  function heldOutflowsHtml(period) {
    const held = period && period.heldOutflowsToConfirm;
    if (!held || !Array.isArray(held.recon) || !held.recon.length) return '';
    // Grok Bot condition 3: an Unavailable term names what could not be read.
    const unreadable = held.total == null && Array.isArray(held.cardMinimumUnreadable)
      ? held.cardMinimumUnreadable.filter(item => item && typeof item.what === 'string') : [];
    const unreadableNote = held.total == null && Array.isArray(held.cardMinimumUnreadable)
      ? `<p class="household-budget-context" data-budget-held-unreadable>Unavailable. Could not read ${unreadable.length
        ? unreadable.map(item => `${escapeHtml(item.label || 'a card minimum')} (${escapeHtml(item.what)})`).join(', ')
        : 'the card-minimum record'}.</p>` : '';
    return `<div class="household-budget-other" data-budget-category="to-confirm" data-budget-held-outflows>
      <h3 class="household-budget-name">To confirm</h3>
      <dl class="household-budget-metrics">${householdBudgetMetric('Not counted as spending', held.total, { recon: held.recon, id: 'to-confirm', unavailableText: 'Unavailable', listRows: true })}</dl>${unreadableNote}
    </div>`;
  }
  return `<div class="payday-household-budget" data-payday-household-budget>
    ${cycle}
    <div class="household-budget-list">${blocks}${heldOutflowsHtml(period)}${savingsPaidSpendingHtml(period)}</div>
    ${reserveInfo}
  </div>`;
}

function calendarPeriodBillsHtml(period) {
  if (period && period.operatingPlanUnavailable) {
    return `<div class="payday-period-bills" data-payday-period-bills>
      ${calendarCurrentUnavailableHtml(period)}
    </div>`;
  }
  const rows = (period && period.bills) || [];
  const visaPayments = typeof BillDetail !== 'undefined' && BillDetail.visaPaymentsHtml
    ? BillDetail.visaPaymentsHtml(period && period.visaPaymentBackfill, period && period.cardPurchaseCoverage)
    : '';
  if (!rows.length) {
    // Forecast withholds the balance after bills (null) when the period's bill
    // total is not known, for example a bill due with no known amount, and that
    // stays so after the period closes. An empty row list must not read as
    // "no bills" then.
    const totalWithheld = !!period && period.afterBills == null;
    return `<div class="payday-period-bills" data-payday-period-bills${totalWithheld ? ' data-bills-unavailable' : ''}>
      <p class="operating-lead">${totalWithheld
        ? 'Unavailable.'
        : 'No bills in this period.'}</p>
      ${visaPayments}
    </div>`;
  }
  const lines = rows.map(periodBillLine).join('');
  const totals = [];
  // A bill with an unknown amount or unknown confidence makes Forecast's period
  // bill load unavailable: no total, remainder or unconfirmed figure is printed
  // as a number then, so the disclosed rows cannot read more certain than the
  // step's own Unavailable.
  const loadUnavailable = !!period && period.periodBillLoadTrust === 'unavailable';
  if (period && period.totalBillsThisPeriod != null && !loadUnavailable) {
    totals.push(`<p class="payday-qual payday-total"><span>Total bills this period</span><span>${money2(period.totalBillsThisPeriod)}</span></p>`);
  } else if (period && period.lookback === true && Object.hasOwn(period, 'unconfirmedBills')) {
    totals.push('<p class="payday-qual payday-total" data-total-bills="unknown"><span>Total bills this period</span><span>Unknown</span></p>');
  }
  if (period && period.paidBills != null && !loadUnavailable) {
    totals.push(`<p class="payday-qual payday-total"><span>Paid bills this period</span><span>${money2(period.paidBills)}</span></p>`);
  }
  if (period && period.lookback === true && Object.hasOwn(period, 'unconfirmedBills')) {
    // A completed period is settlement evidence, not an amount due: it
    // prints what its evidence does not prove paid (Forecast's figure,
    // Unknown when an amount is unknown), never a "remaining to pay" $0.
    // A saved close shows nothing for it (Grok Bot, recorded on #1113): the
    // archive keeps no such figure, and today's never reaches a past period.
    const estimated = period.unconfirmedBills != null && !loadUnavailable && period.unconfirmedBillsTrust === 'estimated';
    if (!period.capturedClose) totals.push(`<p class="payday-qual payday-total payday-total-strong" data-unconfirmed-bills data-unconfirmed-bills-trust="${period.unconfirmedBills == null || loadUnavailable ? 'unavailable' : estimated ? 'estimated' : 'calculated'}"><span>Not confirmed paid</span><span>${period.unconfirmedBills == null || loadUnavailable ? 'Unknown' : money2(period.unconfirmedBills)}</span></p>`);
  } else if (period && period.remainingBills != null && !loadUnavailable) {
    totals.push(`<p class="payday-qual payday-total payday-total-strong"><span>Remaining bills to pay</span><span>${money2(period.remainingBills)}</span></p>`);
  }
  return `<div class="payday-period-bills" data-payday-period-bills>
    <div class="operating-lines">${lines}</div>
    ${visaPayments}
    <p class="operating-note">The Bills deduction uses the assigned amounts of every bill in this period, paid or not. Paid bills shows the settled amounts displayed above.</p>
    ${totals.length ? `<div class="payday-totals">${totals.join('')}</div>` : ''}
  </div>`;
}

function calendarFromTodayEvidenceHtml(period, plan) {
  if (!period) return '';
  const confirmedSavings = plan && Forecast.savingsEarmarksState(plan, period.start).status !== 'setup-unknown';
  const planUnavailable = period.operatingPlanUnavailable === true;
  const numeric = value => typeof value === 'number' && Number.isFinite(value);
  const escape = value => String(value == null ? '' : value).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const costMoney = row => numeric(row.cost) && ['confirmed', 'estimated'].includes(row.confidence)
    ? money2(row.cost) : 'Unavailable';
  const today = period.fromTodayFunding;
  const todayKnown = !planUnavailable && today && today.basis === 'Budget-from-today'
    && (today.status === 'ready' || today.status === 'funding-gap')
    && (today.trust === 'calculated' || today.trust === 'estimated') && numeric(today.contribution);
  const todayMoney = amount => todayKnown && numeric(amount)
    ? money2(amount) : 'Unavailable';
  const forwardItems = rows => (rows || []).map(row => `<div class="budget-funding-item" data-from-today-cost="${escape(row.id)}">
    <h3>${escape(row.label)}</h3>
    <div class="operating-line"><span>Proposed contribution</span><span>${todayMoney(row.contribution)}</span></div>
    <div class="operating-line"><span>Cumulative proposed / cost</span><span>${todayMoney(row.cumulativeProposed)} / ${costMoney(row)}</span></div>
    <div class="operating-line"><span>Remaining requirement</span><span>${todayMoney(row.remainingGap)}</span></div>
    <p class="operating-note">Planning date: ${escape(row.date || 'Unknown')}${numeric(row.ceiling) && row.ceiling > row.cost ? ` · upper cost ${money2(row.ceiling)}` : ''}. ${numeric(row.actualSaved) ? 'Actual saved: ' + money2(row.actualSaved) + '. Destination account: ' + (row.reserveParts && row.reserveParts.length ? row.reserveParts.map(part => escape(part.label || part.accountId)).join(' · ') : 'unknown') + '.' : 'Actual saved and destination account: unknown.'}</p>
  </div>`).join('');
  const fromTodayBody = today ? `<div data-from-today="${escape(today.asOf)}">
    <p class="operating-note">${todayKnown ? 'A new proposal dated' : 'Evidence checked for'} ${escape(today.asOf)}.${todayKnown ? '' : confirmedSavings ? ' Additional contributions are withheld.' : ' No savings proposal is available.'}</p>
    ${todayKnown ? `<p class="operating-note">Chequing evidence: ${escape(today.cashAsOf)}. Spending observed through ${escape(today.observationAsOf)}.</p>
      <div class="operating-line"><span>Current chequing cash</span><span>${todayMoney(today.currentCash)}</span></div>
      <div class="operating-line"><span>Remaining bills and debt payments</span><span>${todayMoney(today.operatingBills)}</span></div>
      <div class="operating-line"><span>Remaining household needs</span><span>${todayMoney(today.remainingHousehold)}</span></div>
      ${Object.prototype.hasOwnProperty.call(today, 'cardPurchaseCoverageReserve') ? `<div class="operating-line" data-from-today-card-coverage><span>Uncovered card purchases - keep in Bills</span><span>${todayMoney(today.cardPurchaseCoverageReserve)}</span></div>` : ''}
      <div class="operating-line"><span>Required operating cash through ${escape(today.currentThrough)}, including the existing cash floor</span><span>${todayMoney(today.requiredOperatingCash)}</span></div>
      <div class="operating-line"><span>Capacity for proposed funding now</span><span>${todayMoney(today.availableNow)}</span></div>
      <div class="operating-line"><span>Proposed to set aside now</span><span>${todayMoney(today.contribution)}</span></div>
      <div class="operating-line"><span>Chequing left after this proposal</span><span>${todayMoney(today.cashAfterProposal)}</span></div>
      ${today.operatingShortfall > 0 ? `<p class="operating-note crit">Current cash is ${todayMoney(today.operatingShortfall)} short of remaining operating needs.</p>` : ''}
      <p class="operating-note">Future receipts in this period: ${todayMoney(today.futureIncomeThisPeriod)}.</p>
      ${forwardItems(today.items)}
      ${today.reason ? `<p class="operating-note crit">${escape(today.reason)}</p>` : ''}
      <details><summary>Forward proposals through ${escape(today.through)}</summary>
      ${(today.periods || []).map(row => `<details data-from-today-period="${escape(row.payday)}"><summary>${escape(row.payday)} · ${todayMoney(row.contribution)} proposed</summary>
        ${row.status === 'unavailable' ? `<p class="operating-note">${escape(row.reason)}</p>` : `${forwardItems(row.items)}<p class="operating-note">Proposed funds still held after scheduled payments: ${todayMoney(row.protectedAfterPayments)}. Remaining requirement: ${todayMoney(row.stillToFund)}.</p>`}
      </details>`).join('')}</details>
      ${(today.unscheduled || []).map(row => `<p class="operating-note">${escape(row.label)} · ${costMoney(row)} · ${escape(row.date || 'Date unknown')}. ${escape(row.reason)} Contribution unavailable.</p>`).join('')}`
      : Array.isArray(today.evidenceFailures) && today.evidenceFailures.length
        ? `<ul class="from-today-evidence">${today.evidenceFailures.map(issue => `<li data-savings-evidence-reason="${escape(issue.code)}">
            <p>${escape(issue.message)}</p>
            ${issue.accountLabel || issue.categoryLabel || issue.date ? `<p class="operating-note">${[issue.accountLabel, issue.categoryLabel, issue.date].filter(Boolean).map(escape).join(' · ')}</p>` : ''}
            ${issue.periodStart || issue.requiredThrough ? `<p class="operating-note">Needed: ${escape(issue.periodStart || today.asOf)} through ${escape(issue.requiredThrough || today.asOf)}.${issue.coverageStart || issue.coverageThrough ? ` Coverage supplied: ${escape(issue.coverageStart || 'unknown start')} through ${escape(issue.coverageThrough || 'unknown end')}.` : ''}</p>` : ''}
            ${issue.action ? `<p class="operating-note">${escape(issue.action)}</p>` : ''}
          </li>`).join('')}</ul>`
        : `<p class="operating-note">${escape(today.reason || 'Current funding evidence is unavailable.')}</p>`}
  </div>` : '';
  const todayHtml = today && !planUnavailable ? `<div class="budget-step" data-from-today-proposal>
    <details class="budget-step-details"><summary class="budget-step-summary">
      <span class="operating-number" aria-hidden="true">↳</span>
      <span class="budget-step-title"><span class="operating-prompt" role="heading" aria-level="2">From today · ${escape(today.asOf)}</span><span class="budget-step-caption">${todayKnown ? 'Current cash proposal' : 'Proposal unavailable'}</span></span>
      <span class="budget-step-value">${todayMoney(today.contribution)}</span><span class="budget-step-chevron" aria-hidden="true">⌄</span>
    </summary><div class="operating-answer budget-step-body">${fromTodayBody}</div></details>
  </div>` : '';
  return todayHtml;
}

// Print-only, hidden from layout and assistive tech (hidden + aria-hidden):
// Forecast's published Balance After Deductions
// (predictedEndingBalanceTerms.balanceAfterDeductions, before savings funding)
// for EVERY advice.payPeriodViews row in order, for renderers that need the
// whole timeline while the Budget page shows one period. Trust, face and
// amount are decided exactly as the selected period's terms
// block in calendarWaterfallHtml decides them (#549/#550): the same tests,
// repeated here because suites load calendarWaterfallHtml on its own.
// test-bad-terms-print.js locks the two to the same output for every row.

function calendarWaterfallHtml(period, liveOverlay, alloc, plan, compactOverview = false, savingsContext = null) {
  if (!period) return '';
  // historicalBadState:begin (one rule, two copies: suites load each renderer
  // on its own; test-uncaptured-close-estimated.js locks the copies identical)
  // One rule for a completed pay period's Balance After Deductions, shared by
  // the Q07 result, the hero, the BAD term row and the hidden timeline.
  // Presentation only: it never changes Forecast's publication, and the
  // Payday shell, the Today card and capture never read it.
  //   'native'    not a completed period, or a captured close (#818): the
  //               published trust stands under the incumbent qualification.
  //   'estimated' a completed period whose close was not captured, with every
  //               term known. Owner decision on #866 (Dale, 2026-11-07): it is
  //               a reconstruction from today's records and plan, so it is
  //               stamped estimated even when Forecast qualifies it as
  //               calculated (fully settled, #868).
  //   'withheld'  a completed period whose close was not captured and whose
  //               terms are not all known: Unavailable.
  // "Every term known" is Forecast's whole-period qualification (income, bills
  // and Household actuals complete for this exact period), or the evidence
  // gates below. Household spending must be evidenced for the exact period:
  // Forecast substitutes a zero hold when actuals are unreadable, and missing
  // is never zero (Atlas 6701429360). Income must be complete for the exact
  // period, so a paycheque that never arrived withholds it (6702317341). Every
  // bill must be settled: an unpaid bill is outside Forecast's past-period
  // assigned bills, so the close would read higher by a bill still owed
  // (Atlas 6714227624). Any bill not settled withholds it.
  const historicalBadState = period => {
    const numeric = value => typeof value === 'number' && Number.isFinite(value);
    const trusted = value => value === 'calculated' || value === 'estimated';
    if (!period || !(period.timelineRole === 'past' || period.lookback === true)) return 'native';
    const history = period.budgetProgress;
    const exact = history?.source === 'Forecast.budgetPeriodProgress'
      && history.start === period.start && history.end === period.end;
    const terms = period.predictedEndingBalanceTerms;
    const termsKnown = !!terms && terms.identity === 'balance-after-deductions' && terms.closes === true
      && ['periodIncome', 'assignedBills', 'householdBudgetHold', 'balanceAfterDeductions'].every(key => numeric(terms[key]))
      && [period.incomeTrust, period.periodBillLoadTrust, period.budgetHoldTrust ?? 'calculated',
        period.balanceAfterDeductionsTrust ?? 'calculated'].every(trusted);
    const qualified = exact && termsKnown
      && [history.income?.actual, history.bills?.actual, history.household?.actual].every(part =>
        part?.completeness === 'complete' && numeric(part.amount) && trusted(part.trust));
    // A captured close is never reconstructed. One complete at capture is its
    // own qualification; a provisional one keeps the incumbent rule.
    if (period.capturedClose?.source === 'period-history') {
      if (period.capturedClose.closingState === 'complete-at-capture') return 'native';
      return exact && terms?.identity === 'balance-after-deductions' && terms.closes === true
        && numeric(terms.balanceAfterDeductions) && trusted(period.balanceAfterDeductionsTrust ?? 'calculated')
        && [history.income?.actual, history.bills?.actual, history.household?.actual].every(part =>
          part?.completeness === 'complete' && numeric(part.amount) && trusted(part.trust)) ? 'native' : 'withheld';
    }
    if (qualified) return 'estimated';
    const householdEvidenced = exact
      && typeof history.coverage?.remainingClaim === 'string' && history.coverage.remainingClaim !== 'unavailable'
      && history.household?.actual?.completeness === 'complete' && numeric(history.household.actual.amount)
      && trusted(history.household.actual.trust)
      && Array.isArray(period.householdBudget)
      && !period.householdBudget.some(row => row && !row.informational && !numeric(row.spent));
    const billEvidence = Array.isArray(history?.bills?.actual?.evidence) ? history.bills.actual.evidence : [];
    const billRowState = row => {
      if (!row || typeof row !== 'object' || row.needsDate) return null;
      if (typeof row.date !== 'string' || row.date < period.start || row.date > period.end) return null;
      if (billEvidence.some(entry => entry && entry.id === row.id && entry.date === row.date && numeric(entry.actual))) return 'settled';
      if (numeric(row.actual) && (row.status === 'PAID' || row.settlement === 'represented')) return 'settled';
      return null;
    };
    const billStates = Array.isArray(period.bills) ? period.bills.map(billRowState) : null;
    const settlementEvidenced = exact
      && history.income?.actual?.completeness === 'complete' && numeric(history.income.actual.amount)
      && trusted(history.income.actual.trust)
      && !!billStates && billStates.every(state => state === 'settled');
    return termsKnown && householdEvidenced && settlementEvidenced ? 'estimated' : 'withheld';
  };
  // historicalBadState:end
  const dailySavings = compactOverview
    && ['Forecast.savingsDailyFunding', 'Budget.savingsDailyFundingUnavailable'].includes(savingsContext?.daily?.source)
    && savingsContext.daily.asOf === savingsContext.asOf ? (savingsContext.daily.periodViews?.find(view => view.id === period.id)?.packet
      || (period.timelineRole === 'current' ? savingsContext.daily : null)) : null;
  const confirmedSavings = plan && Forecast.savingsEarmarksState(plan, period.start).status !== 'setup-unknown';
  const planUnavailable = period.operatingPlanUnavailable === true;
  const inventoryCandidate = savingsContext?.inventory;
  const savingsInventory = inventoryCandidate?.source === 'Forecast.savingsInventory'
    && inventoryCandidate.status === 'ready' && inventoryCandidate.nonAdditive === true
    && inventoryCandidate.currency === 'CAD' && Array.isArray(inventoryCandidate.goals)
    && Array.isArray(inventoryCandidate.pools) && isValidIsoCalendarDate(savingsContext.asOf)
    && inventoryCandidate.asOf === savingsContext.asOf ? inventoryCandidate : null;
  // Forecast owns dated reported stock separately from today's backing and
  // contribution. Neither a held daily packet nor old balance evidence may
  // grant funding permission or erase a valid, truthfully dated report.
  const stock = compactOverview ? savingsInventory?.reportedStock : dailySavings?.stock ?? savingsInventory?.observedStock;
  const retainedEstimate = liveOverlay?.retainedRefresh?.figureTrust === 'estimated'
    || period.displayFigureTrust === 'estimated';
  const stockPools = savingsInventory?.pools?.length === 2 ? savingsInventory.pools : dailySavings?.backing?.pools;
  const stockKnown = stock?.status === 'ready' && stock.basis === (compactOverview ? 'reported-savings-stock' : 'observed-savings-stock')
    && stock.nonAdditive === true && stock.currency === 'CAD' && stock.asOf === savingsContext.asOf
    && stock.trust === 'calculated' && stock.evidenceTrust === (compactOverview ? 'provider-reported' : 'verified')
    && Array.isArray(stock.accountIds) && stock.accountIds.length === 2
    && stock.accountIds.every(id => typeof id === 'string')
    && new Set(stock.accountIds).size === 2
    && (!compactOverview || isValidIsoCalendarDate(stock.balanceFrom) && isValidIsoCalendarDate(stock.balanceThrough)
      && stock.balanceFrom <= stock.balanceThrough && stock.balanceThrough <= savingsContext.asOf
      && Array.isArray(stock.balanceDates) && stock.balanceDates.length === 2
      && new Set(stock.balanceDates.map(row => row?.accountId)).size === 2
      && stock.balanceDates.every(row => isValidIsoCalendarDate(row?.date)
        && row.date >= stock.balanceFrom && row.date <= stock.balanceThrough && stock.accountIds?.includes(row.accountId)))
    && typeof stock.amount === 'number' && Number.isFinite(stock.amount)
    && stockPools?.length === 2
    && new Set(stockPools.map(pool => pool?.accountId)).size === 2
    && stockPools.every(pool => stock.accountIds.includes(pool.accountId))
    // A completed period never borrows a later balance: savings evidence
    // dated after its last day is not that period's savings (#818, 5.9).
    && !((period.timelineRole === 'past' || period.lookback === true)
      && !((stock.balanceThrough ?? stock.asOf) <= period.end));
  const stockDateLabel = stockKnown && compactOverview ? 'Observed ' + stock.balanceFrom
    + (stock.balanceFrom === stock.balanceThrough ? '' : ' – ' + stock.balanceThrough) : '';
  const stockEvidence = `<p class="operating-note" data-budget-savings-stock-evidence>${stockKnown
    ? (compactOverview ? 'Combined provider-reported savings balance. ' + budgetBrowseEscape(stockDateLabel)
      + '.' : 'Combined observed savings balance as of ' + budgetBrowseEscape(stock.asOf) + '.')
      + (stock.pendingState !== 'clear' ? ' Pending movement evidence is unresolved.' : '')
    : 'Both savings accounts require valid dated reported balances. No partial balance or zero is assumed.'}</p>`;
  // Active period: Current Balance at the top is the hub. Opening is not
  // a Balance After Deductions term, so it is not printed on this
  // household waterfall. Next / lookback periods still show their cash
  // opening.
  const showSnapshotOpening = period.role !== 'active';

  // Every opening branch below already prints period.cashNote once (as the
  // glance note or as the lead), so it is not appended a second time.
  const projectedNote = period.projected
    ? '<p class="operating-note">Projected.</p>' : '';
  // #818: say when a completed period is shown as captured at its close,
  // and when that close's plan differs from the period's earlier capture.
  // Suites load this renderer on its own too: the same rule as budgetSavedClose.
  const captured = (period.timelineRole === 'past' || period.lookback === true)
    && period.capturedClose?.source === 'period-history' ? period.capturedClose : null;
  const capturedDay = captured && typeof captured.capturedAt === 'string'
    ? Forecast.financialDate(captured.capturedAt) : null;
  const capturedNote = captured ? `<p class="operating-note" data-budget-captured-close${captured.planChangedSinceEarlierCapture === true ? ' data-budget-captured-plan-changed' : ''}>${
    captured.planChangedSinceEarlierCapture === true
      ? `Plan changed after this period's earlier capture; close captured ${budgetBrowseEscape(capturedDay || 'on an unknown date')}.`
      : `Shown as captured when this period closed (${budgetBrowseEscape(capturedDay || 'date unknown')}).`}</p>` : '';
  const lookbackNote = (period.lookback
    ? '<p class="operating-note">Lookback.</p>' : '') + capturedNote;
  const openingUnknownNote = period.role === 'active' && !period.openingKnown && period.cashNote
    ? `<p class="operating-note">${escapeHtml(period.cashNote)}</p>` : '';
  // `kind` is a presentation hint only (opening / balance) so the
  // running-balance thread can be styled as one sequence.
  const q = (number, prompt, answer, kind, summary) => {
    if (summary && (!planUnavailable || compactOverview && number === 'savings')) {
      // Overview values are published Forecast fields, never sums of details.
      const known = (summary.stock === true || !planUnavailable) && typeof summary.amount === 'number' && Number.isFinite(summary.amount)
        && (summary.trust === 'calculated' || summary.trust === 'estimated'
          || (!summary.trustRequired && summary.trust == null));
      // Geometry only: size each already-published step against period income.
      // Never derive another financial total or read a formatted HTML value.
      const scaleKnown = typeof period.available === 'number' && Number.isFinite(period.available)
        && period.available >= 0 && ['calculated', 'estimated'].includes(period.incomeTrust);
      const positionKnown = typeof summary.barStart === 'number' && Number.isFinite(summary.barStart);
      // Every row shares the same income units and zero. Deficit periods get
      // an equal negative half; signed dollars remain published Forecast values.
      const signedScale = scaleKnown && period.available > 0 && [
        [period.afterBills, period.afterBillsTrust],
        [period.afterHouseholdBudget, period.balanceAfterDeductionsTrust],
        [finalAmount, finalTrust],
      ].some(([value, trust]) => typeof value === 'number' && Number.isFinite(value)
        && value < 0 && (trust == null || ['calculated', 'estimated'].includes(trust)));
      const barKnown = known && positionKnown && scaleKnown && period.available > 0;
      const zero = signedScale ? 50 : 0;
      const units = signedScale ? 50 : 100;
      const start = barKnown ? zero + summary.barStart / period.available * units : zero;
      const end = barKnown ? start + summary.amount / period.available * units : zero;
      const low = Math.min(start, end), high = Math.max(start, end);
      const deficit = known && positionKnown && (summary.barStart < 0
        || (summary.amount < 0 && (kind === 'balance' || number === '02')));
      const state = !known ? 'unknown' : scaleKnown && period.available === 0 ? 'zero-income'
        : !barKnown ? 'unscaled' : deficit ? 'deficit' : 'known';
      const segment = (left, right, negative) => right > left
        ? `<span class="budget-waterfall-bar${negative ? ' is-negative' : ''}" style="left:${left}%;width:${right - left}%"></span>` : '';
      const bars = barKnown
        ? segment(Math.max(0, low), Math.min(zero, high), true)
          + segment(Math.max(zero, low), Math.min(100, high), false) : '';
      const overflowStart = barKnown && low < -1e-9, overflowEnd = barKnown && high > 100 + 1e-9;
      const classes = `${state === 'unknown' ? ' is-unknown' : deficit ? ' is-deficit'
        : state === 'zero-income' || state === 'unscaled' ? ' is-noscale' : ''}${signedScale ? ' is-signed' : ''}`
        + `${overflowStart ? ' is-overflow-start' : ''}${overflowEnd ? ' is-overflow-end' : ''}`;
      const ratioKey = compactOverview ? ({ '02': 'income', '04': 'bills', '06': 'household', savings: 'savings' })[number] : null;
      const progress = ratioKey ? (ratioKey === 'savings'
        ? budgetProgressFor(period, savingsContext?.asOf ?? period.budgetProgressAsOf)
        : budgetProgressFor(period))?.[ratioKey] : null;
      const evidence = ratioKey ? budgetProgressEvidenceHtml(progress, ratioKey, period) : '';
      // appendix prints even when the step total is unavailable (print-only rows).
      let detail = `${known || summary.discloseUnknown ? answer : '<p class="operating-note">Unavailable.</p>'}${evidence}${summary.appendix || ''}`;
      if (ratioKey === 'savings') {
        // Pool-backed totals and this payday's proposals have distinct sources.
        // No grouping, allocation or financial total is calculated in the page.
        const inventory = savingsInventory;
        const proposedKnown = !planUnavailable && savingsFundingKnown;
        const seen = new Set();
        const goals = inventory ? [...inventory.goals, ...inventory.pools.flatMap(pool => pool.plannedGoals || [])]
          .filter(goal => goal?.key && !seen.has(goal.key) && seen.add(goal.key)) : [];
        const amount = (value, trust) => typeof value === 'number' && Number.isFinite(value) && value >= 0
          && ['calculated', 'estimated'].includes(trust)
          ? budgetBrowseMoney(value, trust) : '<span class="budget-v3-unknown">Unknown</span>';
        const proposed = field => field?.completeness === 'proposal'
          && typeof field.amount === 'number' && Number.isFinite(field.amount) && field.amount >= 0
          && ['calculated', 'estimated'].includes(field.trust)
          ? budgetBrowseMoney(field.amount, field.trust) : '<span class="budget-v3-unknown">Unknown</span>';
        // Select an existing Forecast window; never reconstruct contribution
        // totals, assign observed pool cash, or substitute this projection for
        // the Savings deduction. A clipped current cycle stays explicitly remaining.
        const timeline = savingsContext?.timeline;
        const projectionKnown = !planUnavailable && !period.lookback && period.timelineRole !== 'past'
          && inventory && timeline?.source === 'Forecast.savingsFundingTimeline'
          && timeline.status === 'ready' && timeline.currency === 'CAD' && timeline.asOf === savingsContext.asOf
          && timeline.nature === 'hypothetical-projection' && timeline.trust === 'estimated'
          && timeline.actionPermission === 'not-granted' && timeline.incrementalInstructions === 'withheld'
          && timeline.actualContributions === null && Array.isArray(timeline.payPeriods) && Array.isArray(timeline.fundingGaps)
          && inventory.revision === null && inventory.pools.every(pool => pool.observedTrust === 'verified'
            && pool.observedAsOf === savingsContext.asOf && pool.status === 'intent-unknown');
        const matches = projectionKnown ? timeline.payPeriods.filter(row =>
          row?.cycleStart === period.start && row.cycleEnd === period.end
          && row.end === period.end && row.nature === 'hypothetical-projection' && row.trust === 'estimated'
          && Array.isArray(row.goals) && (row.windowKind === 'full-cycle' && row.start === period.start
            || row.windowKind === 'as-of-residual' && row.start === timeline.asOf && row.start > period.start
              && row.start <= period.end && period.timelineRole === 'current')) : [];
        const projection = matches.length === 1 ? matches[0] : null;
        const projectionGaps = projection ? timeline.fundingGaps.filter(row => isValidIsoCalendarDate(row.date)
          && row.date >= projection.start && row.date <= projection.end) : [];
        const projectionLabel = projection?.windowKind === 'as-of-residual'
          ? 'Remaining this period' : 'This period';
        const projectionWindow = projection ? '<p class="operating-note" data-budget-savings-projection-window>Hypothetical projection · '
          + budgetBrowseEscape(fmtDate(projection.start)) + ' – ' + budgetBrowseEscape(fmtDate(projection.end))
          + '. Actual contributions unknown.</p>' : '';
        const rows = goals.map(goal => {
          const ref = goal.goalRef || goal.ref;
          const contribution = proposedKnown && ref?.kind !== 'group' && goal.resolved !== false
            ? progress?.goals?.find(row => row.id === ref?.id)?.proposal : null;
          const projectedGoals = projection?.goals.filter(row => row.key === goal.key) || [];
          const projectedGoal = projectedGoals.length === 1 && goal.resolved !== false
            ? projectedGoals[0] : null;
          const projectedAmount = projectedGoal?.actualSaved === null && projectedGoal.actualContribution === null
            && projectedGoal.trust === 'estimated' ? projectedGoal.projectedContribution : null;
          const needed = typeof goal.targetMax === 'number' && Number.isFinite(goal.targetMax) && goal.targetMax >= goal.target
            ? amount(goal.target, goal.targetTrust) + (goal.targetMax > goal.target ? ' – ' + amount(goal.targetMax, goal.targetTrust) : '')
            : '<span class="budget-v3-unknown">Unknown</span>';
          const savedTrust = retainedEstimate && goal.backedTrust === 'calculated' ? 'estimated' : goal.backedTrust;
          return `<li data-budget-savings-total-goal="${budgetBrowseEscape(goal.key)}">
            <span>${budgetBrowseEscape(goal.label || 'Goal name not confirmed')}</span>
            <span><span data-budget-savings-total-saved>${amount(goal.backedTrust === 'calculated' ? goal.backed : null, savedTrust)}</span> / <span data-budget-savings-total-needed>${needed}</span><small>Saved / needed</small></span>
            <span><span data-budget-savings-proposed${projection ? ' data-budget-savings-projection' : ''}>${projection ? amount(projectedAmount, 'estimated') : proposed(contribution)}</span><small>${projection ? projectionLabel : 'This period'}</small></span>
          </li>`;
        }).join('');
        const gap = proposedKnown && period.plannedCostFunding?.gap;
        detail = `<section data-budget-planned-savings-summary>
          ${!proposedKnown ? '<p data-budget-savings-unconfirmed>Funding plan not confirmed</p>' : ''}
          ${projectionGaps.length ? '<p class="crit" data-budget-savings-projection-gap>Funding shortfall · see Info</p>' : ''}
          ${rows ? '<ul class="budget-savings-contributions">' + rows + '</ul>' : ''}
          ${!rows ? '<p>Total goal savings not confirmed</p>' : ''}
          ${gap ? '<p class="crit">Funding shortfall: ' + budgetBrowseMoney(gap.shortBy, period.plannedCostFunding.trust) + '.</p>' : ''}
          <details class="budget-savings-info" data-budget-savings-info><summary>Info</summary><div>${stockEvidence}${projectionWindow}${projection ? '<p class="operating-note">Unknown dated requirements remain unknown.</p>' : ''}${projectionGaps.map(row => '<p class="operating-note crit" data-budget-savings-projection-gap-detail>' + budgetBrowseEscape(fmtDate(row.date)) + ' · ' + budgetBrowseEscape(row.poolId === null ? 'Operating cash' : timeline.pools?.find(pool => pool.id === row.poolId)?.label || 'Pool name unknown') + ' · projected shortfall ' + amount(row.amount, 'estimated') + '</p>').join('')}${inventory && typeof SavingsInventory !== 'undefined' ? SavingsInventory.html(savingsContext?.daily || inventory, { asOf: savingsContext?.asOf, period }) : ''}${answer}${evidence}</div></details>
        </section>`;
        if (dailySavings) detail = budgetDailySavingsHtml(dailySavings, `${stockEvidence}${answer}${evidence}`, inventory, { asOf: savingsContext?.asOf, period });
      }
      const graph = summary.stock ? '' : ratioKey && ratioKey !== 'savings' ? budgetProgressBarHtml(progress, ratioKey) : `<span class="budget-waterfall-track${classes}" data-budget-bar-state="${state}" aria-hidden="true">
        ${bars}${signedScale ? '<span class="budget-waterfall-zero">0</span>' : ''}${state === 'zero-income'
          ? '<span class="budget-waterfall-scale-note">Zero income</span>' : state === 'unscaled'
            ? '<span class="budget-waterfall-scale-note">Scale unavailable</span>' : ''}
        ${overflowStart ? '<span class="budget-waterfall-overflow at-start">←</span>' : ''}${overflowEnd ? '<span class="budget-waterfall-overflow at-end">→</span>' : ''}
      </span>`;
      // Print-only Q07 hooks: data-budget-result-trust (null stamp = calculated)
      // and [data-budget-result-amount], the money2 text, empty when unavailable. Visible text is unchanged.
      const resultHook = number === '07' && !(ratioKey && ratioKey !== 'savings');
      const resultTrust = known ? summary.trust === 'estimated' ? 'estimated' : 'calculated' : 'unavailable';
      return `<div class="operating-question budget-step${kind ? ` budget-step-${kind}` : ''}" data-operating-question="${number}" data-operating-prompt="${prompt}"${compactOverview && number === '07' ? ' data-budget-period-result' : ''}${resultHook ? ` data-budget-result-trust="${resultTrust}"` : ''}${summary.stock ? ' data-budget-savings-stock' : ''}>
        <details class="budget-step-details">
          <summary class="budget-step-summary">
            <span class="operating-number" aria-hidden="true">${summary.stock ? '•' : number === '02' || kind === 'credit' ? '+' : (number === '04' || number === '06' || number === 'savings' ? '−' : '=')}</span>
            <span class="budget-step-title"><span class="operating-prompt" role="heading" aria-level="2">${prompt}</span>${compactOverview ? summary.stock && stockDateLabel ? `<span class="budget-step-caption" data-budget-savings-observed-date>${budgetBrowseEscape(stockDateLabel)}</span>` : '' : summary.note ? `<span class="budget-step-caption">${escapeHtml(summary.note)}</span>` : ''}</span>
            ${graph}
            <span class="budget-step-value"${known && summary.amount < 0 ? ' data-sign="negative"' : ''}>${ratioKey && ratioKey !== 'savings' ? budgetProgressValueHtml(progress, ratioKey, { savedClose: !!captured }) : resultHook
              ? `${known ? '' : 'Unavailable'}<span data-budget-result-amount>${known ? money2(summary.amount) : ''}</span>`
              : known ? money2(summary.amount) : 'Unavailable'}</span>
            <span class="budget-step-chevron" aria-hidden="true">⌄</span>
          </summary>
          <div class="operating-answer budget-step-body">${detail}</div>
        </details>
      </div>`;
    }
    return `<div class="operating-question${kind ? ` operating-${kind}` : ''}" data-operating-question="${number}" data-operating-prompt="${prompt}">
      <div class="operating-number">${number}</div>
      <h2 class="operating-prompt">${prompt}</h2>
      <div class="operating-answer">${answer}${summary?.appendix || ''}</div>
    </div>`;
  };
  const unavailable = planUnavailable ? calendarCurrentUnavailableHtml(period) : null;
  let opening = '';
  if (showSnapshotOpening) {
    if (period.openingKnown) {
      const openingAlloc = {
        available: period.opening != null ? period.opening : period.currentBalance,
        cashBasis: null,
        asOf: period.start,
      };
      opening = q('01', 'Opening balance',
        cashGlanceHtml(openingAlloc, null, period.cashNote), 'opening');
    } else {
      opening = q('01', 'Opening balance',
        `<div class="payday-cash" data-payday-cash>
          <p class="operating-lead">${escapeHtml(period.cashNote) || 'Opening is not today\'s balance.'}</p>
        </div>`, 'opening');
    }
  }
  const funding = period.plannedCostFunding;
  const numeric = value => typeof value === 'number' && Number.isFinite(value);
  const fundingKnown = funding && (funding.status === 'ready' || funding.status === 'funding-gap')
    && funding.start === period.start && funding.end === period.end
    && numeric(funding.contribution) && funding.contribution >= 0 && numeric(funding.afterProposedFunding)
    && (funding.trust === 'calculated' || funding.trust === 'estimated');
  const savingsPublication = compactOverview
    ? budgetProgressFor(period, savingsContext?.asOf ?? period.budgetProgressAsOf) : null;
  const savingsFundingKnown = fundingKnown && (!compactOverview
    || savingsPublication && funding.source === 'Forecast.planSpendPaydayFunding' && funding.basis === 'selected-Budget-period'
      && funding.asOf === savingsPublication?.asOf);
  const escape = value => String(value == null ? '' : value).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fundMoney = value => fundingKnown && numeric(value) ? money2(value) : 'Unavailable';
  const costMoney = row => numeric(row.cost) && ['confirmed', 'estimated'].includes(row.confidence)
    ? money2(row.cost) : 'Unavailable';
  const costRows = funding && Array.isArray(funding.items) ? funding.items : [];
  const unscheduled = fundingKnown && Array.isArray(funding.unscheduled) ? funding.unscheduled : [];
  const itemDetails = `${costRows.map(row => `<div class="budget-funding-item" data-budget-funding-item="${escape(row.id)}">
      <h3>${escape(row.label)}</h3>
      <div class="operating-line"><span>This period — proposed</span><span>${fundMoney(row.contribution)}</span></div>
      <div class="operating-line"><span>Cumulative proposed / cost</span><span>${fundMoney(row.cumulativeProposed)} / ${costMoney(row)}</span></div>
      <div class="operating-line"><span>Still to set aside after this period</span><span>${fundMoney(row.remainingGap)}</span></div>
      ${numeric(row.ceiling) && numeric(row.cost) && row.ceiling > row.cost ? `<p class="operating-note">Cost range: ${costMoney(row)}–${money2(row.ceiling)}.</p>` : ''}
      <p class="operating-note">Planning date: ${escape(row.date || 'Unavailable')} · Destination account: ${row.reserveParts && row.reserveParts.length ? row.reserveParts.map(part => escape(part.label || part.accountId)).join(' · ') : 'unavailable'} · Actual saved: ${numeric(row.actualSaved) ? money2(row.actualSaved) : 'unavailable'}.</p>
    </div>`).join('')}`;
  const fundingBody = fundingKnown ? `${itemDetails}
    ${unscheduled.map(row => `<div class="budget-funding-item" data-budget-funding-item="${escape(row.id)}"><h3>${escape(row.label)}</h3>
      <p>${costMoney(row)} · ${escape(row.date || row.when || 'Date unknown')}</p><p class="operating-note">${escape(row.reason)} Proposed contribution and saved balance: unavailable.</p></div>`).join('')}
    ${funding.gap ? `<p class="operating-note crit">Funding shortfall: ${fundMoney(funding.gap.shortBy)}.</p>` : ''}
    ${numeric(funding.proposedFundingForBillPayments) && funding.proposedFundingForBillPayments > 0 ? `<p class="operating-note">${fundMoney(funding.proposedFundingForBillPayments)} of this period's bill deduction is paid from earlier proposed funding. Forecast adds that protection back once in the final proposed balance, so the payment and contribution are not deducted twice.</p>` : ''}`
    : `<p class="operating-note">${escape(funding && funding.reason || 'Unavailable.')}${confirmedSavings ? '' : ' Actual saved balances and the original payday plan remain unavailable.'}</p>${itemDetails}`;
  // A closing arithmetic identity does not qualify historical income, bill
  // settlement and Household evidence as a whole-period BAD publication.
  // Withhold only the aggregate presentation; keep each published source term.
  // An uncaptured completed close is a reconstruction (historicalBadState).
  const badState = historicalBadState(period);
  const historicalBadWithheld = badState === 'withheld';
  const historicalBadEstimated = badState === 'estimated';
  const historicalBadEstimatedNote = 'Reconstructed, not saved: Atlas did not save this close when the period ended, so it is worked out from this period\'s records with today\'s plan.';
  const historicalBadNote = 'Historical Balance After Deductions is unavailable. Whole-period income, bill settlement and Household evidence have not been qualified together. Household transaction coverage alone does not qualify this balance.';
  // A reconstructed close is Forecast's own published term, before any
  // proposed funding: funding was never applied to a completed period.
  const fundedBalanceKnown = !historicalBadWithheld && !historicalBadEstimated && fundingKnown && numeric(funding.afterProposedFunding);
  const finalAmount = historicalBadEstimated ? period.predictedEndingBalanceTerms.balanceAfterDeductions : historicalBadWithheld ? null : dailySavings ? period.afterHouseholdBudget : fundedBalanceKnown ? funding.afterProposedFunding
    : (period.predictedEndingBalance != null ? period.predictedEndingBalance : period.afterHouseholdBudget);
  const finalTrust = historicalBadEstimated ? 'estimated' : historicalBadWithheld ? 'unavailable' : dailySavings ? period.balanceAfterDeductionsTrust : fundedBalanceKnown ? funding.trust : period.balanceAfterDeductionsTrust;
  // Forecast's optional household/final trust stamp is null for calculated
  // values; explicit unavailable/unknown/untrusted stamps still fail closed.
  const finalKnown = numeric(finalAmount) && (finalTrust == null || ['calculated', 'estimated'].includes(finalTrust));
  const finalCaption = dailySavings ? 'After bills and household budget, before unsent savings top-ups' : fundedBalanceKnown
    ? 'After bills, household and proposed funding — retain any future carry'
    : 'Before savings — the funding deduction is unavailable';
  // Same print-only result hooks as Q07 on the non-compact hero.
  const finalHero = !planUnavailable ? `<div class="budget-period-result" data-budget-period-result data-budget-result-trust="${finalKnown ? finalTrust === 'estimated' ? 'estimated' : 'calculated' : 'unavailable'}">
    <h2>Balance After Deductions</h2>
    <p class="budget-period-result-value"${finalKnown && finalAmount < 0 ? ' data-sign="negative"' : ''}>${finalKnown
      ? `<span data-budget-result-amount>${money2(finalAmount)}</span>` : 'Unavailable<span data-budget-result-amount></span>'}</p>
    ${(historicalBadEstimated ? historicalBadEstimatedNote : historicalBadWithheld ? historicalBadNote : compactOverview ? fundedBalanceKnown ? '' : 'Before savings · funding unavailable' : finalCaption) ? `<p class="budget-period-result-caption">${historicalBadEstimated ? historicalBadEstimatedNote : historicalBadWithheld ? historicalBadNote : compactOverview ? fundedBalanceKnown ? '' : 'Before savings · funding unavailable' : finalCaption}</p>` : ''}
  </div>` : '';
  // Print-only: Forecast's published Balance After Deductions terms for this
  // pay period (advice.payPeriodViews[i].predictedEndingBalanceTerms). Every
  // amount is read from that one object; nothing is added, subtracted or
  // substituted here. A missing, non-closing or untrusted term is Unavailable;
  // there is no fallback to afterHouseholdBudget, funding or plan strings.
  // Stable hooks for other renderers: [data-bad-terms] per period, then
  // [data-bad-term="<key>"] [data-bad-term-value] with data-bad-term-trust.
  // [data-bad-term-amount] sits inside the value: the same money2 text with
  // no ≈ prefix (the trust attribute carries estimated); empty when unavailable.
  const badTerms = period.predictedEndingBalanceTerms;
  const badTermsKnown = !!badTerms && badTerms.identity === 'balance-after-deductions' && badTerms.closes === true;
  // The household term's meaning follows the period's role in Forecast's
  // calendarHouseholdBudget: a completed period deducts observed spending
  // only; the current and future periods hold the greater of plan or spent.
  // This printer owns both the detail label and the face words
  // (data-bad-term-face-label) that budget-blend copies; no second decision.
  const householdTermCompleted = period.timelineRole === 'past' || period.lookback === true;
  const householdTermLabel = householdTermCompleted ? 'Household (spending observed, incl. Other)'
    : 'Household (greater of plan or spent, incl. Other)';
  // Display tidy-up (owner screenshots): the current/future face carries no
  // sub-label; the detail label above still names the term. A completed
  // period keeps its words.
  const householdTermFace = householdTermCompleted ? 'Spending observed' : '';
  const badTermRow = (key, label, trust, nullIsCalculated, faceLabel) => {
    const value = badTermsKnown ? badTerms[key] : null;
    const raw = trust == null && nullIsCalculated ? 'calculated' : trust;
    const estimated = (retainedEstimate && raw === 'calculated')
      || (historicalBadEstimated && key === 'balanceAfterDeductions');
    const stamp = estimated ? 'estimated' : raw;
    const known = !(historicalBadWithheld && key === 'balanceAfterDeductions')
      && numeric(value) && (stamp === 'calculated' || stamp === 'estimated');
    return `<div class="operating-line" data-bad-term="${key}" data-bad-term-trust="${known ? stamp : 'unavailable'}"${faceLabel ? ` data-bad-term-face-label="${escapeHtml(faceLabel)}"` : ''}><span data-bad-term-label>${label}</span><span data-bad-term-value>${known ? '' : 'Unavailable'}<span data-bad-term-amount>${known ? money2(value) : ''}</span></span></div>`;
  };
  // When the Q07 figure is the after-proposed-funding balance, say so: the
  // published term is before savings funding, so the two are not one figure.
  // Forecast deducts linked savings-item spending (not paid from Savings) as its
  // own named term (A4b). It is printed only when Forecast publishes it, so every
  // other period is unchanged and the printed terms add up to the printed result.
  const badItemTermPublished = badTermsKnown && Object.hasOwn(badTerms, 'savingsItemSpending');
  // Rank 18: held outflows (To confirm), deducted once as their own term.
  const badHeldTermPublished = badTermsKnown && Object.hasOwn(badTerms, 'heldOutflowSpending');
  // Grok Bot (Plan #6): manual-card (MBNA, Triangle) payments beyond the minimum, its own term.
  const badBeyondTermPublished = badTermsKnown && Object.hasOwn(badTerms, 'manualCardPaymentBeyondMinimum');
  // Desk ruling (E) (#1573): the card targets less the minimums already in the bills, signed (a negative term gives back a
  // minimum that purchases already counted above repay). Printed as published, with the Credit breakdown's trust.
  const badCardTermPublished = badTermsKnown && Object.hasOwn(badTerms, 'cardRepaymentAdjustment');
  const badCardTermTrust = period.stackSummary && period.stackSummary.creditBreakdown ? period.stackSummary.creditBreakdown.trust : null;
  const badTermsFace = !dailySavings && fundedBalanceKnown ? 'after-proposed-funding' : 'balance-after-deductions';
  const badTermsHtml = `<div class="operating-lines budget-bad-terms" data-bad-terms data-bad-terms-period="${escape(period.id || period.start || '')}" data-bad-terms-status="${badTermsKnown ? 'published' : 'unavailable'}" data-bad-terms-face="${badTermsFace}">
    ${historicalBadEstimated ? `<p class="operating-note" data-bad-historical-reconstructed>${historicalBadEstimatedNote}</p>` : historicalBadWithheld ? `<p class="operating-note" data-bad-historical-withheld>${historicalBadNote}</p>` : ''}
    ${badTermRow('periodIncome', 'Period income', period.incomeTrust, false)}
    ${badTermRow('assignedBills', 'Assigned bills (incl. required debt minimums)', period.periodBillLoadTrust, false)}
    ${badTermRow('householdBudgetHold', householdTermLabel, period.budgetHoldTrust, true, householdTermFace)}
    ${badItemTermPublished ? badTermRow('savingsItemSpending', 'Savings item spending (linked purchases not paid from Savings)', null, true) + '\n    ' : ''}${badHeldTermPublished ? badTermRow('heldOutflowSpending', 'To confirm (not spending)', null, true) + '\n    ' : ''}${badBeyondTermPublished ? badTermRow('manualCardPaymentBeyondMinimum', 'Card payments beyond the minimum (MBNA, Triangle)', null, true) + '\n    ' : ''}${badCardTermPublished ? badTermRow('cardRepaymentAdjustment', 'Card repayment targets beyond the minimums', badCardTermTrust, true) + '\n    ' : ''}${badTermRow('balanceAfterDeductions', 'Balance After Deductions', period.balanceAfterDeductionsTrust, true)}
  </div>`;
  const today = period.fromTodayFunding;
  const todayHtml = calendarFromTodayEvidenceHtml(period, plan);
  const savingsRow = () => q('savings', compactOverview ? 'Reported combined savings' : 'Proposed savings', planUnavailable ? unavailable : fundingBody, null,
    compactOverview ? { stock: true, amount: stockKnown ? stock.amount : null,
      trust: !stockKnown ? 'unavailable' : retainedEstimate ? 'estimated' : stock.trust,
      trustRequired: true, discloseUnknown: true,
      note: 'Combined observed savings balance; item funding is separate' }
    : { amount: savingsFundingKnown ? funding.contribution : null, trust: savingsFundingKnown ? funding.trust : 'unavailable',
      trustRequired: true, discloseUnknown: true, barStart: savingsFundingKnown && fundedBalanceKnown ? funding.afterProposedFunding : null,
      note: 'Named costs - proposed funding, separate from actual saved cash' });
  return `${compactOverview ? "" : todayHtml}<section class="calendar-waterfall" data-calendar-waterfall="${escapeHtml(period.id) || ''}" data-calendar-role="${escapeHtml(period.role) || ''}"${planUnavailable ? ' data-operating-plan="unavailable"' : ''}>
    <div class="payday-group calendar-waterfall-head">${escapeHtml(period.label)}${period.rangeLabel ? ` · ${escapeHtml(period.rangeLabel)}` : ''}</div>
    ${compactOverview ? `<p class="budget-period-flow-heading">Full-period projection</p><details class="budget-period-info"><summary aria-label="About the selected period figures">ⓘ</summary><div data-budget-period-info-body>
      ${lookbackNote}${projectedNote}${openingUnknownNote}
      ${opening}${todayHtml}</div></details>`
      : `${lookbackNote}${projectedNote}${openingUnknownNote}`}
    ${compactOverview ? '' : finalHero}
    ${compactOverview ? '' : opening}
    ${q('02', 'Income', planUnavailable ? unavailable : calendarIncomeHtml(period), null,
      { amount: period.available, trust: period.incomeTrust, trustRequired: true, barStart: 0, note: 'Receipts and dates — planned or received' })}
    ${q('04', 'Bills', planUnavailable ? unavailable : calendarPeriodBillsHtml(period), null,
      { amount: period.periodBillLoad, trust: period.periodBillLoadTrust, trustRequired: true, discloseUnknown: true, barStart: period.afterBills, note: 'Period deduction, including required debt minimums' })}
    ${q('05', 'Balance after bills', planUnavailable ? unavailable : runningLeftoverHtml(period.afterBills != null ? period.afterBills : period.afterRemainingBills), 'balance',
      { amount: period.afterBills != null ? period.afterBills : period.afterRemainingBills, trust: period.afterBillsTrust, trustRequired: true, barStart: 0, note: 'Period income after the bill deduction' })}
    ${q('06', 'Household budget', planUnavailable ? unavailable : calendarBudgetHtml(period, liveOverlay, plan,
      compactOverview ? budgetRemainingEvidenceContext(period) : {}), null,
      { amount: period.budgetHold, trust: period.budgetHoldTrust, barStart: period.afterHouseholdBudget, note: 'Targets, actual spending and the period reserve' })}
    ${compactOverview ? '' : savingsRow()}
    ${!dailySavings && fundingKnown && numeric(funding.proposedFundingForBillPayments) && funding.proposedFundingForBillPayments > 0
      ? q('reserve-use', 'Earlier proposed funding for bills',
        '', 'credit',
        { amount: funding.proposedFundingForBillPayments, trust: funding.trust, trustRequired: true, barStart: 0 }) : ''}
    ${q('07', 'Balance After Deductions', planUnavailable ? unavailable : (compactOverview
      ? `<p class="operating-note">${historicalBadEstimated ? historicalBadEstimatedNote : historicalBadWithheld ? historicalBadNote : `Full-period projection: ${finalCaption}.`}</p>`
      : runningLeftoverHtml(finalAmount, finalTrust)), 'balance',
      { amount: finalAmount, trust: finalTrust, discloseUnknown: true, barStart: 0, appendix: badTermsHtml, note: historicalBadEstimated ? historicalBadEstimatedNote : historicalBadWithheld ? historicalBadNote : fundedBalanceKnown
        ? 'After bills, household and proposed funding — retain any future carry'
        : 'Before savings — the funding deduction is unavailable' })}
    ${compactOverview ? savingsRow() : ''}
  </section>`;

}

function payPeriodRangeLabel(period) {
  if (!period) return 'Pay period unavailable';
  if (period.rangeLabel) return period.rangeLabel;
  if (period.start && period.end) return `${fmtDate(period.start)} – ${fmtDate(period.end)}`;
  return period.start ? fmtDate(period.start) : 'Pay period unavailable';
}

// Keep the dated source and the reason for a withholding when showing Forecast's funding notes.
function budgetFundingReason(reason) {
  return String(reason ?? '')
    .replace(/^estimate [—-] /i, '')
    .replace('Estimated from the reported Savings balance dated ', 'Based on the reported Savings balance dated ')
    .replace('The estimated close is withheld', 'The close is withheld');
}

function budgetDailyNeededHtml(row) {
  return row.neededRange ? budgetV3Money(row.neededRange.min, row.trust)
    + ' - ' + budgetV3Money(row.neededRange.max, row.trust)
    : budgetV3Money(row.needed, row.neededTrust ?? row.trust);
}

// ATLAS-024 Paid / Still to fund. Paid is Forecast's published
// commitmentCost fact on the goal row (confirmedLinkedPaid). Still to fund
// is Forecast's row-owned publication (PA-2a, Decision 2): stillToFund with
// its trust and reason on the same row the period packet serves, so a
// historical or projected row carries that period's own figure (or Unknown)
// and never borrows today's gap. Nothing is subtracted or recomputed here;
// the figure prints only as published, with its planning basis on
// the figure itself, and Unknown (with the published reason) otherwise —
// never 0, and the row is never hidden. The legacy funding-schedule
// stillToFund join (missing Saved read as 0) is retired. Fill geometry is
// ratio-only against the published original cost and draws nothing when a
// point fact it needs is not published. A row that carries no published
// commitmentCost at all keeps its prior face.

// ATLAS-024 Paid / Still to fund. Paid is Forecast's published
// commitmentCost fact on the goal row (confirmedLinkedPaid). Still to fund
// is Forecast's row-owned publication (PA-2a, Decision 2): stillToFund with
// its trust and reason on the same row the period packet serves, so a
// historical or projected row carries that period's own figure (or Unknown)
// and never borrows today's gap. Nothing is subtracted or recomputed here;
// the figure prints only as published, with its planning basis on
// the figure itself, and Unknown (with the published reason) otherwise —
// never 0, and the row is never hidden. The legacy funding-schedule
// stillToFund join (missing Saved read as 0) is retired. Fill geometry is
// ratio-only against the published original cost and draws nothing when a
// point fact it needs is not published. A row that carries no published
// commitmentCost at all keeps its prior face.
const budgetGoalCostFact = fact => fact && fact.status === 'known'
  ? (typeof fact.amount === 'number' && Number.isFinite(fact.amount) ? { amount: fact.amount }
    : fact.range && Number.isFinite(fact.range.min) && Number.isFinite(fact.range.max) ? { range: fact.range } : null)
  : null;

// Decision 2 copy, shown beside every estimated Still to fund figure.
// Settlement proves no further funding, not the amount or date actually paid.
const budgetGoalOwnerSettled = row => row?.commitmentCost?.ownerConfirmation?.status === 'full'
  && budgetGoalCostFact(row.commitmentCost.unpaidCost)?.amount === 0;
// An owner-confirmed paid goal gets no pool allocation by design, so its Saved
// figure is a published zero that would read as missing money.

// An owner-confirmed paid goal gets no pool allocation by design, so its Saved
// figure is a published zero that would read as missing money.
const BUDGET_GOAL_OWNER_PAID_WORD = 'Paid by owner';

const BUDGET_GOAL_OWNER_PAID_NOTE = 'no pool money needed';

const BUDGET_GOAL_OWNER_PAID_TEXT = BUDGET_GOAL_OWNER_PAID_WORD + ' · ' + BUDGET_GOAL_OWNER_PAID_NOTE;

// The Travel Visa annual fee is a bill, not a savings goal. Forecast still
// publishes its yearly-bill funding row (the reserve protection is unchanged),
// but the Savings lists do not print it: it is shown under Bills as an
// upcoming annual bill (budgetUpcomingAnnualBill). Display-only — the
// packet, its funding and its totals are never altered here. Identity is
// the published row key, which Forecast derives from the backing item's
// source + id; the label, amount and date are never matched.
const BUDGET_SAVINGS_ANNUAL_BILL_ROW = 'yearly-bill:travelvisa-annual-fee-2027';

const BUDGET_SAVINGS_ANNUAL_BILL_ID = 'travelvisa-annual-fee-2027';
// One neutral note in every state — normal publication, unavailable-
// publication fallback (bare or prefixed identity), historical period and
// the occurrence's own period (Atlas, Slack 1791764127.160729, superseding
// the destination-claiming copy of 4243785333): it states only that the fee
// is treated as a bill and that its funding is unchanged, and never claims
// anything about the Bills destination the current view happens to render.

// One neutral note in every state — normal publication, unavailable-
// publication fallback (bare or prefixed identity), historical period and
// the occurrence's own period (Atlas, Slack 1791764127.160729, superseding
// the destination-claiming copy of 4243785333): it states only that the fee
// is treated as a bill and that its funding is unchanged, and never claims
// anything about the Bills destination the current view happens to render.
const BUDGET_SAVINGS_ANNUAL_BILL_NOTE = 'Travel Visa annual fee is treated as a bill; its funding is unchanged.';

function budgetDailySavingsRows(packet, inventory, roster = []) {
  let rows;
  if (packet?.rows?.length) {
    rows = packet.period?.kind === 'projected' && packet.forecastClosing != null
      ? (packet.forecastClosing?.status === 'ready' ? packet.forecastClosing.rows : packet.forecastClosing?.gap ? [] : packet.plannedRequirements?.rows || []).map(row => ({ ...row,
        saved: row.forecastSaved ?? null, savedTrust: row.forecastSaved == null ? 'unknown' : 'estimated',
        thisPeriod: row.forecastContribution ?? null, thisPeriodTrust: row.forecastContribution == null ? 'unknown' : 'estimated' }))
      : packet.rows;
  } else {
    // Preserve published goal names even when policy/evidence withholds amounts.
    // This roster supplies labels only; no old proposal/backing is substituted.
    const seen = new Set();
    rows = [...(inventory?.goals || []), ...(inventory?.pools || []).flatMap(pool => pool.plannedGoals || []),
      ...roster.map(row => ({ key: row.id, label: row.label }))]
      .filter(row => row?.key && !seen.has(row.key) && seen.add(row.key))
      .map(row => ({ key: row.key, label: row.label, saved: null, needed: null, thisPeriod: null }));
  }
  // The unavailable-publication fallback above names roster items by their
  // bare item id, not the published row key, so the exclusion must match
  // both canonical identity forms of this one fee — never its label.
  const visible = rows.filter(row => row?.key !== BUDGET_SAVINGS_ANNUAL_BILL_ROW
    && row?.key !== BUDGET_SAVINGS_ANNUAL_BILL_ID);
  if (visible.length !== rows.length) visible.annualBillExcluded = true;
  return visible;
}

function budgetSavingsAnnualBillNoteHtml(listed) {
  if (!listed?.annualBillExcluded) return '';
  return `<p class="budget-savings-bill-note" data-budget-savings-annual-bill-note>${BUDGET_SAVINGS_ANNUAL_BILL_NOTE}</p>`;
}

// Presentation join only. A grouped row's members are already published by
// Forecast (backing.items, plus unresolved for withheld members) and its
// this-period components already published in period.cycleAllocations —
// the same entries Forecast itself sums into the row's thisPeriod. Nothing
// here computes a figure: a member prints only when its key matches exactly
// one published item, and a member allocation prints only when exactly one
// published allocation names it; otherwise the figure stays unavailable and
// the group-level published value stands. Settled members are absent from
// the publication and are never reconstructed here.
//
// The allocation identity follows the period kind Forecast publishes:
// current packets name allocations by occurrence key (item.key), projected
// packets by bare requirement id (item.id) — the same split Forecast's own
// row sums use. Only the applicable form is consulted (never a dual-alias
// fallback), and it must be unique across the published items and the
// allocations alike; an ambiguous identity fails closed. Historical packets
// withhold the group's figures (rows publish needed=null /
// neededTrust=unknown while backing items retain current requirement
// metadata), so member figures withhold identically: names and dates are
// the published roster, never today's numbers under a historical group.

// Presentation join only. A grouped row's members are already published by
// Forecast (backing.items, plus unresolved for withheld members) and its
// this-period components already published in period.cycleAllocations —
// the same entries Forecast itself sums into the row's thisPeriod. Nothing
// here computes a figure: a member prints only when its key matches exactly
// one published item, and a member allocation prints only when exactly one
// published allocation names it; otherwise the figure stays unavailable and
// the group-level published value stands. Settled members are absent from
// the publication and are never reconstructed here.
//
// The allocation identity follows the period kind Forecast publishes:
// current packets name allocations by occurrence key (item.key), projected
// packets by bare requirement id (item.id) — the same split Forecast's own
// row sums use. Only the applicable form is consulted (never a dual-alias
// fallback), and it must be unique across the published items and the
// allocations alike; an ambiguous identity fails closed. Historical packets
// withhold the group's figures (rows publish needed=null /
// neededTrust=unknown while backing items retain current requirement
// metadata), so member figures withhold identically: names and dates are
// the published roster, never today's numbers under a historical group.
function budgetSavingsRowMembers(packet, row) {
  const keys = Array.isArray(row?.members) ? row.members : [];
  if (keys.length < 2) return null;
  const closing = packet?.period?.kind === 'projected' && packet.forecastClosing?.status === 'ready';
  const published = closing ? packet.forecastClosing.items.map(item => ({ ...item,
      saved: item.forecastSaved, trust: item.forecastTrust })) : packet?.period?.kind === 'projected' && packet.plannedRequirements
      ? packet.plannedRequirements.items : [...(packet?.backing?.items || []), ...(packet?.unresolved || [])];
  const byKey = new Map();
  for (const item of published) {
    if (!item?.key) continue;
    byKey.set(item.key, byKey.has(item.key) ? null : item);
  }
  const projected = packet?.period?.kind === 'projected';
  const identityOf = item => projected && !closing ? item?.id : item?.key;
  const identityCounts = new Map();
  for (const item of published) {
    const identity = identityOf(item);
    if (typeof identity === 'string' && identity)
      identityCounts.set(identity, (identityCounts.get(identity) || 0) + 1);
  }
  const allocations = new Map();
  for (const part of (closing ? packet.forecastClosing.allocations : projected && packet.plannedRequirements ? [] : packet?.period?.cycleAllocations) || []) {
    if (typeof part?.id !== 'string') continue;
    allocations.set(part.id, allocations.has(part.id) ? null : part);
  }
  const seen = new Set(), members = [];
  for (const key of keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const item = byKey.get(key) || null;
    const identity = item ? identityOf(item) : null;
    const allocation = typeof identity === 'string' && identityCounts.get(identity) === 1
      ? allocations.get(identity) : undefined;
    members.push({ key, item, thisPeriod: allocation ? allocation.amount : null });
  }
  const found = members.filter(member => member.item);
  const groupLabels = [...new Set(found.map(member => member.item.groupLabel).filter(Boolean))];
  const groups = [...new Set(found.map(member => member.item.group).filter(Boolean))];
  const title = groupLabels.length === 1 ? groupLabels[0]
    : groups.length === 1 && groups[0] === 'burrards-team-fees' ? 'Burrards team fees' : row.label;
  return { title, members, historical: packet?.period?.kind === 'historical' };
}

function budgetSavingsMemberFigures(member, thisPeriodTrust, historical = false) {
  const item = member.item;
  const withheld = budgetV3Money(null, 'unknown');
  return {
    name: item ? item.label : 'Member name unavailable',
    date: item?.date || null,
    saved: historical ? withheld
      // Savings audit (PR 3): Saved carries its own published tag; never stronger than the need's.
      : item ? budgetV3Money(item.saved, item.saved == null ? 'unknown'
        : item.trust !== 'unknown' && item.savedTrust === 'estimated' ? 'estimated' : item.trust) : withheld,
    needed: historical ? withheld
      : item ? budgetDailyNeededHtml(item) : withheld,
    proposed: historical ? withheld
      : budgetV3Money(member.thisPeriod, member.thisPeriod == null ? 'unknown' : thisPeriodTrust),
  };
}

function budgetSavingsCostHtml(packet, row, withheld = false) {
  if (typeof SavingsInventory === 'undefined') return '';
  const projected = packet.period?.kind === 'projected';
  const cost = SavingsInventory.commitmentCostHtml(row, { withheld: withheld || packet.period?.kind === 'historical' || projected,
    withholdSaved: packet.period?.kind === 'historical',
    savedLabel: projected ? 'Saved at period close'
      : packet.goalAllocation?.status === 'ready' && packet.backing?.status !== 'ready' ? 'Saved allocation' : 'Currently backed' });
  return (cost ? '<details class="budget-savings-members"><summary>Cost breakdown</summary>' + cost + '</details>' : '')
    + (!withheld && SavingsInventory.linkEvidenceHtml ? SavingsInventory.linkEvidenceHtml(packet, row) : '');
}

function budgetDailySavingsHtml(packet, retainedEvidence = '', inventory = null, context = {}) {
  const projected = packet.period?.kind === 'projected';
  const value = budgetV3Money;
  const listed = budgetDailySavingsRows(packet, inventory);
  const annualBillNote = budgetSavingsAnnualBillNoteHtml(listed);
  const rows = listed.map(row => {
    const needed = budgetDailyNeededHtml(row);
    const group = budgetSavingsRowMembers(packet, row);
    const members = group ? `<ul class="budget-savings-members">${group.members.map(member => {
      const figures = budgetSavingsMemberFigures(member, row.thisPeriodTrust, group.historical);
      return `<li data-budget-savings-member="${budgetV3Escape(member.key)}">
      <span>${budgetV3Escape(figures.name)}${figures.date ? ` <small>${budgetV3Escape(fmtDate(figures.date))}</small>` : ''}</span>
      <span><span data-budget-savings-member-saved>${figures.saved}</span> / <span data-budget-savings-member-needed>${figures.needed}</span><small>Saved / needed</small></span>
      <span><span data-budget-savings-member-proposed>${figures.proposed}</span><small>This period</small></span>
      ${budgetSavingsCostHtml(packet, member.item)}
    </li>`;
    }).join('')}</ul>` : '';
    return `<li data-budget-savings-total-goal="${budgetV3Escape(row.key)}">
      <span>${budgetV3Escape(group ? group.title : row.label)}</span>
      ${budgetGoalOwnerSettled(row) ? `<span><span data-budget-savings-total-saved>${BUDGET_GOAL_OWNER_PAID_TEXT}</span></span>`
        : `<span><span data-budget-savings-total-saved>${value(row.saved, row.savedTrust)}</span> / <span data-budget-savings-total-needed>${needed}</span><small>Saved / needed</small></span>`}
      <span><span data-budget-savings-proposed>${value(row.thisPeriod, row.thisPeriodTrust)}</span><small>This period</small></span>${budgetSavingsCostHtml(packet, row, listed.filter(other => other.key === row.key).length !== 1)}${members}
    </li>`;
  }).join('');
  const period = projected ? { ...packet.period, proposal: packet.forecastClosing?.contribution ?? null,
    trust: packet.forecastClosing?.trust || 'unknown' } : packet.period;
  const projectedReasons = projected ? [...new Set([
    packet.forecastClosing?.status !== 'ready'
      ? packet.forecastClosing?.reason || 'Closing Savings data is unavailable.' : null,
    packet.period?.status === 'unavailable' ? packet.period.reason : null,
  ].filter(reason => typeof reason === 'string' && reason))] : [];
  // Opening facts belong to Forecast's surviving roster, never to the closing
  // row/member roster. Keep their actual asOf visible inside the disclosure.
  const openingRows = projected && !packet.forecastClosing?.gap ? packet.plannedRequirements?.rows || [] : [];
  const openingCosts = typeof SavingsInventory === 'undefined' ? '' : openingRows.map(row => {
    const cost = SavingsInventory.commitmentCostHtml(row, { savedLabel: 'Saved allocation',
      withheld: openingRows.filter(other => other.key === row.key).length !== 1 });
    return cost ? '<li><b>' + budgetV3Escape(row.label) + '</b>' + cost + '</li>' : '';
  }).join('');
  return `<section data-budget-planned-savings-summary data-budget-daily-savings${projected ? ' data-budget-savings-forecast-evidence' : ''}>
    <ul class="budget-savings-contributions">${rows || (projected && (packet.forecastClosing?.status === 'ready' || packet.plannedRequirements?.rows.length === 0 && !packet.forecastClosing?.gap) ? '<li>No remaining Savings requirements.</li>' : '<li>Named savings unavailable.</li>')}</ul>${annualBillNote}
    <p class="operating-line"><span>${projected ? 'Added this period' : 'Unsent top-up today'}</span><strong data-budget-daily-proposal>${value(period?.proposal, period?.trust)}</strong></p>
    <details class="budget-savings-info" data-budget-savings-info><summary>Info</summary><div>
      ${projected ? projectedReasons.map(reason => '<p>' + budgetV3Escape(budgetFundingReason(reason)) + '</p>').join('')
        : '<p>' + budgetV3Escape(packet.allocationDescription || 'Savings allocation evidence is unavailable.') + ' Saved amounts are reported earmarks, not money moved or bills paid.</p>'}
      ${!projected && (packet.period?.reason || packet.backing?.reason) ? '<p>' + budgetV3Escape(budgetFundingReason(packet.period?.reason || packet.backing?.reason)) + '</p>' : ''}
      ${openingCosts ? '<details data-savings-opening-costs><summary>Opening costs for surviving requirements</summary><ul>' + openingCosts + '</ul></details>' : ''}
      ${projected ? `<div class="operating-line"><span>Savings at period close</span><span>${value(packet.forecastClosing?.stock, packet.forecastClosing?.trust)}</span></div>
      ${packet.forecastClosing?.status === 'ready' ? `<div class="operating-line"><span>Bills at period close (both chequing accounts)</span><span>${value(packet.forecastClosing?.operatingCash, packet.forecastClosing?.trust)}</span></div>` : ''}
      <div class="operating-line"><span>Added since this opening</span><span>${value(packet.forecastClosing?.projectedContributions, packet.forecastClosing?.trust)}</span></div>
      <div class="operating-line"><span>Goal costs</span><span>${value(packet.forecastClosing?.projectedDraws, packet.forecastClosing?.trust)}</span></div>
      ${packet.forecastClosing?.projectedDeficitCoverage > 0 ? `<div class="operating-line"><span>Deficit coverage</span><span>${value(packet.forecastClosing.projectedDeficitCoverage, packet.forecastClosing.trust)}</span></div>` : ''}
      <div class="operating-line"><span>Unallocated Savings</span><span>${value(packet.forecastClosing?.unallocated, packet.forecastClosing?.trust)}</span></div>
      ${packet.forecastClosing?.status === 'ready' && packet.forecastClosing?.gap ? `<div class="operating-line"><span>Uncovered Bills gap · ${budgetV3Escape(fmtDate(packet.forecastClosing.gap.date))}</span><span>${value(packet.forecastClosing.gap.shortBy, packet.forecastClosing.gap.trust)}</span></div>` : ''}` : `<div class="operating-line"><span>Period balance before proposals</span><span>${value(period?.nativePeriodSurplus, period?.trust)}</span></div>
      <div class="operating-line"><span>Funding entitlement</span><span>${value(period?.entitlement, period?.trust)}</span></div>
      <div class="operating-line"><span>Proved transfers this cycle</span><span>${value(period?.transferred, period?.trust)}</span></div>
      <div class="operating-line"><span>Remaining entitlement</span><span>${value(period?.remainingEntitlement, period?.trust)}</span></div>
      <div class="operating-line"><span>Unassigned capacity</span><span>${value(period?.unassigned, period?.trust)}</span></div>
      <p>Only matched settled transfers count. Pending or unmatched movement stays unresolved. Proposals grant no permission to move money.</p>`}
      ${inventory && typeof SavingsInventory !== 'undefined' ? SavingsInventory.html(packet, context) : ''}
      ${!projected || retainedEvidence ? `<details data-budget-savings-legacy-evidence><summary>Earlier planning calculation &amp; obligation evidence</summary>${retainedEvidence}</details>` : ''}
    </div></details></section>`;
}

function paydayBucketRow(label, allocated, wanted, shortfall, opts) {
  const bits = [];
  const preformatted = !!(opts && opts.preformatted);
  if (allocated != null) bits.push(preformatted ? allocated : money2(allocated));
  if (wanted != null && (allocated == null || Number(allocated) !== Number(wanted))) {
    bits.push(`of ${money2(wanted)}`);
  }
  if (shortfall != null && Number(shortfall) > 0) bits.push(`short ${money2(shortfall)}`);
  return `<div class="operating-line"><span>${escapeHtml(label)}</span><span>${bits.join(' · ') || '—'}</span></div>`;
}

const budgetBrowseKnown = value => typeof value === 'number' && Number.isFinite(value);

const budgetBrowseEscape = value => String(value == null ? '' : value).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function budgetBrowseMoney(value, trust, asOfHtml) {
  return budgetBrowseKnown(value) && !['unavailable', 'unknown', 'untrusted'].includes(trust)
    ? trust === 'estimated' && asOfHtml ? `${money2(value)} ${asOfHtml}`
    : money2(value)
    : '<span class="budget-browse-unknown">Unavailable</span>';
}

function budgetBrowseHistorical(period) {
  return !!(period && (period.timelineRole === 'past' || period.lookback === true));
}

// #818: the saved close a completed period is shown from, or null. A saved
// close carries, row by row, the planned amounts in force when its period
// closed, and its own period totals (income, bills, the spending deduction).
// It keeps no period progress publication, which is the comparison of actual
// against plan, and no trust word on a household category row. Every surface
// that words a completed period's plan follows this one rule, so none calls
// the whole plan unavailable beside saved amounts another prints.
// calendarBudgetHtml and calendarWaterfallHtml spell the same rule inline,
// because suites load those two renderers without the rest of this file.

// #818: the saved close a completed period is shown from, or null. A saved
// close carries, row by row, the planned amounts in force when its period
// closed, and its own period totals (income, bills, the spending deduction).
// It keeps no period progress publication, which is the comparison of actual
// against plan, and no trust word on a household category row. Every surface
// that words a completed period's plan follows this one rule, so none calls
// the whole plan unavailable beside saved amounts another prints.
// calendarBudgetHtml and calendarWaterfallHtml spell the same rule inline,
// because suites load those two renderers without the rest of this file.
function budgetSavedClose(period) {
  return budgetBrowseHistorical(period) && period.capturedClose?.source === 'period-history'
    ? period.capturedClose : null;
}

const BUDGET_SAVED_CLOSE_COMPARISON_NOTE = 'The amounts this close saved are shown on their own lines. It did not save the comparison of actual against plan.';

function budgetProgressFor(period, asOf) {
  const pub = period?.budgetProgress;
  const expectedAsOf = arguments.length > 1 ? asOf : period?.budgetProgressAsOf;
  return pub?.source === 'Forecast.budgetPeriodProgress' && isValidIsoCalendarDate(pub.asOf)
    && pub.currency === 'CAD' && pub.asOf === expectedAsOf
    && isValidIsoCalendarDate(pub.start) && isValidIsoCalendarDate(pub.end) && pub.start <= pub.end
    && pub.start === period.start && pub.end === period.end ? pub : null;
}

function budgetProgressAmountKnown(field) {
  return field && ['complete', 'partial'].includes(field.completeness)
    && ['calculated', 'estimated'].includes(field.trust)
    && typeof field.amount === 'number' && Number.isFinite(field.amount);
}

function budgetGoalContributionKnown(field) {
  return budgetProgressAmountKnown(field) && field.completeness === 'complete' && field.amount >= 0;
}

function budgetGoalPresentation(goal) {
  const confirmed = goal && ['funded', 'still-to-fund'].includes(goal.status)
    && [goal.required, goal.fulfilled].every(budgetGoalContributionKnown)
    && budgetProgressAmountKnown(goal.remaining) && goal.remaining.completeness === 'complete';
  return { confirmed, kind: confirmed ? goal.status : 'not-confirmed',
    label: confirmed ? goal.status === 'funded' ? 'Funded' : 'Still to fund' : 'Not confirmed' };
}

function budgetRemainingEvidenceContext(period, asOf) {
  // A projected allowance is labeled as such, and historical original plans
  // are already withheld. Current Remaining requires complete actual evidence.
  if (period?.projected || budgetBrowseHistorical(period)) return {};
  const publication = arguments.length > 1 ? budgetProgressFor(period, asOf) : budgetProgressFor(period);
  const actual = publication?.household?.actual;
  return { remainingEvidenceIncomplete: !budgetProgressAmountKnown(actual) || actual.completeness !== 'complete',
    remainingEvidenceReason: actual?.reason || '' };
}

function budgetProgressValueHtml(pair, key, opts = {}) {
  const amount = (field, planned = false) => budgetProgressAmountKnown(field) && (!planned || field.amount >= 0)
    ? budgetBrowseMoney(field.amount, field.trust) : '<span class="budget-v3-unknown">Unknown</span>';
  // Canonical amounts stamped on the outer span under exactly the
  // predicates that print them (Household whole-dollar face, Option B):
  // the blend tile reads these typed values instead of re-parsing the
  // printed cents. Unknown sides omit the attribute. Inert everywhere
  // else — the printed strings are byte-identical.
  const actualStamp = budgetProgressAmountKnown(pair?.actual) ? ` data-budget-actual-amount="${pair.actual.amount}"` : '';
  const plannedStamp = budgetProgressAmountKnown(pair?.planned) && pair.planned.amount >= 0 ? ` data-budget-planned-amount="${pair.planned.amount}"` : '';
  const partial = pair?.actual?.completeness === 'partial';
  // #821: a stale bank feed marks known spending as incomplete, not final.
  const feedIncomplete = opts.bankFeedStale === true;
  const actualKnown = budgetProgressAmountKnown(pair?.actual), plannedKnown = budgetProgressAmountKnown(pair?.planned);
  // A saved close kept no actual-against-plan comparison: name that piece,
  // not an unknown plan and not its totals, which it saved and prints.
  if (!actualKnown && !plannedKnown && opts.savedClose === true) return `<span data-budget-ratio="${key}" data-budget-saved-close-comparison="not-saved"><span data-budget-ratio-actual><span class="budget-v3-unknown">Comparison not saved</span></span><span class="budget-cash-sr" data-budget-ratio-plan>The comparison of actual against plan was not saved with this close</span></span>`;
  if (!actualKnown && !plannedKnown) return `<span data-budget-ratio="${key}"${actualStamp}${plannedStamp}><span data-budget-ratio-actual>${amount(null)}</span><span class="budget-cash-sr" data-budget-ratio-plan>Actual and plan unknown</span></span>`;
  return `<span data-budget-ratio="${key}"${actualStamp}${plannedStamp}><span data-budget-ratio-actual>${amount(pair?.actual)}${partial && actualKnown ? '<span data-budget-progress-partial aria-hidden="true">*</span><span class="budget-cash-sr"> partial evidence</span>' : ''}${feedIncomplete && actualKnown ? ' ' + budgetSpentIncompleteHtml() : ''}</span><span aria-hidden="true"> / </span><span class="budget-cash-sr"> of planned </span><span data-budget-ratio-plan>${amount(pair?.planned, true)}</span></span>`;
}

function budgetProgressBarHtml(pair, key) {
  const known = budgetProgressAmountKnown(pair?.actual) && pair.actual.completeness === 'complete'
    && budgetProgressAmountKnown(pair?.planned) && pair.planned.completeness === 'complete' && pair.planned.amount >= 0;
  const positiveScale = known && pair.planned.amount > 0 && pair.actual.amount >= 0;
  const over = known && pair.planned.amount >= 0 && pair.actual.amount > pair.planned.amount;
  const state = !known ? 'unknown' : pair.actual.amount < 0 ? 'deficit' : pair.planned.amount === 0 ? 'zero-plan' : 'known';
  return `<span class="budget-waterfall-track${!known ? ' is-unknown' : state === 'deficit' ? ' is-deficit' : !positiveScale ? ' is-noscale' : ''} budget-progress-track${over ? ' is-over-plan' : ''}" data-budget-bar-state="${state}" data-budget-progress-kind="${key}" aria-hidden="true">${positiveScale ? `<span class="budget-waterfall-bar" style="left:0%;width:${Math.min(100, pair.actual.amount / pair.planned.amount * 100)}%"></span>` : ''}${over ? '<span class="budget-progress-over">!</span>' : ''}</span>`;
}

function budgetProgressEvidenceHtml(pair, key, period) {
  const line = (label, field) => `<p>${label}: ${budgetProgressAmountKnown(field) ? budgetBrowseMoney(field.amount, field.trust) : 'Unavailable'}${field?.completeness === 'partial' ? ' - partial evidence' : ''}.</p>${field?.reason ? `<p>${budgetBrowseEscape(field.reason)}</p>` : ''}`;
  // A saved close prints its saved planned amounts and period totals on
  // their own lines. Only the comparison of actual against plan is missing,
  // so only that is named.
  const savedComparisonMissing = !pair && key !== 'savings' && !!budgetSavedClose(period);
  const savedAttr = savedComparisonMissing ? ' data-budget-saved-close-comparison="not-saved"' : '';
  const unavailableNote = savedComparisonMissing ? BUDGET_SAVED_CLOSE_COMPARISON_NOTE : 'Exact-period amounts and their evidence are unavailable.';
  if (savedComparisonMissing && key !== 'household') {
    return `<section class="budget-progress-evidence" data-budget-progress-evidence="${key}"${savedAttr}><h3>Actual against plan</h3><p>Comparison: Not saved with this close.</p><p>${unavailableNote}</p></section>`;
  }
  if (key === 'household') {
    // The sealed progress publication owns actual spending and original plan.
    // Neither is the protective reserve used by the deduction waterfall.
    return `<section class="budget-progress-evidence budget-household-total" data-budget-progress-evidence="household"${savedAttr}>
      <h3>Household Budget Total</h3><p class="budget-household-total-label">Actual / Planned</p>
      <strong data-household-budget-progress-total>${budgetProgressValueHtml(pair, key, { savedClose: savedComparisonMissing })}</strong>
      <p>${budgetBrowseEscape(pair?.semantics || unavailableNote)}</p>
      ${pair?.planned?.reason ? `<p>${budgetBrowseEscape(pair.planned.reason)}</p>` : ''}
      ${pair?.actual?.reason ? `<p>${budgetBrowseEscape(pair.actual.reason)}</p>` : ''}
      ${pair?.actual?.includesPending ? '<p>Incurred spending includes observed pending transactions.</p>' : ''}
    </section>`;
  }
  const goals = key === 'savings' && Array.isArray(pair?.goals) ? pair.goals.map(row => {
    const state = budgetGoalPresentation(row);
    const contribution = (field, signed = false) => budgetProgressAmountKnown(field) && (signed || field.amount >= 0)
      ? field : { ...field, amount: null, completeness: 'unavailable' };
    return `<section data-budget-goal-fulfillment-evidence="${budgetBrowseEscape(row.id)}"><h3>${budgetBrowseEscape(row.label || 'Goal name not confirmed')}</h3><p>${period ? budgetBrowseEscape(payPeriodRangeLabel(period)) : 'Selected pay period'}.</p>${line('Required this period', contribution(row.required))}${line('Confirmed fulfilled this period', contribution(row.fulfilled))}${line('Remaining this period', contribution(row.remaining, true))}<p>${state.label}. ${budgetBrowseEscape(row.reason || '')}</p></section>`;
  }).join('') : '';
  return `<section class="budget-progress-evidence" data-budget-progress-evidence="${key}"><h3>${key === 'savings' ? 'Period contribution evidence' : 'Actual and original plan'}</h3>${line(key === 'savings' ? 'Required' : 'Original plan', pair?.planned)}${line('Actual', pair?.actual)}<p>${budgetBrowseEscape(pair?.semantics || 'Exact-period amounts and their evidence are unavailable.')}</p>${pair?.actual?.includesPending ? '<p>Incurred spending includes observed pending transactions.</p>' : ''}${goals}</section>`;
}

// #821 (owner decision 2026-11-08): the Forecast feed verdict, for the
// current period of an applied live overlay only. A completed or projected
// period, or a page with no live packet, makes no freshness claim.

function budgetSpentIncompleteHtml() {
  return '<span class="budget-spent-incomplete" data-budget-spent-incomplete>Incomplete</span>';
}

// Where the household consistently goes over plan, from saved closes only
// (Forecast.categorySpendingTrends). Prints Forecast's counts and averages;
// computes nothing. Shown with the current period only.

// Approved v3 presentation. The incumbents are publishBudgetPeriodFunding
// (dated Today proposal), planSpendPaydayFunding (exact payday schedule),
// and its exact payday schedule. Geometry uses ratios only; no money totals.
const budgetV3Escape = value => String(value == null ? '' : value).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const budgetV3Known = (amount, trust) => typeof amount === 'number' && Number.isFinite(amount)
  && ['calculated', 'estimated'].includes(trust);

const budgetV3Money = (amount, trust) => budgetV3Known(amount, trust)
  ? money2(amount)
  : '<span class="budget-v3-unknown">Unavailable</span>';

function savedBudgetCloseHtml(period) {
  return calendarWaterfallHtml(period, null, null, null);
}
