/* Stack Wallet block 'credit' (B4): the Credit card. Design: the Stack Wallet artifact (invented data).
 *
 * Reads the selected pay period's view.stackSummary.credit: Forecast's one card-target publication for the view (desk
 * ruling (E), #1573), Forecast.stackCreditLines on the view's own cardPeriodMovements and bills split, built with the period:
 *   -> { lines: [{ id, label, paid, spent, net, minimum, toGo (figures {amount|null, trust, reasons}), status,
 *                  minimumCovered: {value: true|false|'unknown'}, transactions }],
 *        totals: { paid, spent, trust, completeness: 'complete'|'partial'|'none', excluded: [ids], reasons } }
 *
 * The closed card compares combined pay-period repayments and spending.
 * Opening it reveals every card. Each sheet shows the three published
 * figures and the underlying activity. A loan or minimum-only line has
 * its own minimum progress. Subtotals never claim full coverage.
 *
 * L-001: prints only what Forecast publishes. No arithmetic on money: a bar's width comes from the shell's one
 * drawing helper (StackBlocks.barWidth), never printed; an unpublished figure prints nothing, never $0.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.StackBlocks) return;
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => typeof v === 'number' && Number.isFinite(v);
  // The page's one money format (StackBlocks.money, whole dollars); '' for an unpublished amount.
  const money = v => window.StackBlocks.money(v);
  const repaymentMoney = v => window.StackBlocks.money(v, { cents: v > 0 && v < 0.5 });
  const roundedToZero = v => num(v) && v > 0 && v < 0.5;
  const hidesShortfall = (paid, target) => num(paid) && num(target) && paid < target
    && money(paid) === money(target);
  const progressMoney = (v, exact) => window.StackBlocks.money(v, { cents: !Number.isInteger(v)
    && (exact || roundedToZero(v)) });
  const paidMoney = r => progressMoney(r.x, r.sentOnly || r.exactPayment || hidesShortfall(r.x, r.target));
  // SEAM1-r6 (TL ruling 2; display only): the Credit head pair and its unassigned note use the ONE Credit pair format the
  // waterfall's Credit line uses (StackBlocks.pairMoney), so both surfaces print the same pair in the same form.
  const pairMoney = (v, beside) => window.StackBlocks.pairMoney(v, beside);

  // A figure whose published trust is unknown or unavailable is no amount, even with a number printed beside it: a dash, never $0.
  const UNKNOWN_TRUST = ['unknown', 'unavailable'];
  const amountOf = figure => (figure && num(figure.amount) && !UNKNOWN_TRUST.includes(figure.trust) ? figure.amount : null);
  // The pending-row marker in the card sheet: a hollow dot with the accessible name "pending" (no printed word, rule B5).
  const PENDING_DOT = '<span class="stack-sheet-txp" role="img" aria-label="pending"></span>';
  // The pending-payment mark on the Credit row and sheet: an ellipsis in muted ink with the accessible name
  // "Payment pending" (no visible status word, rule B5; matches the Bills card's pending mark).
  const PENDING_MARK = '<span class="stack-credit-pend" role="img" aria-label="pending">\u2026</span>'; // CORE1-r4 R30 (M1)
  const CHEV = '<svg class="stack-chev" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 2.5 9.5 7 5 11.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // The one Forecast reading per render: memoised on the ctx object the shell passes to every block, so the sheet
  // reads the same lines this card prints.
  const readings = new WeakMap();
  // Forecast's creditDisplayView adds the {paid, total} pairs to a finished or upcoming period, whose published record has none.
  const drawn = v => (typeof ForecastCardPeriod !== 'undefined' && ForecastCardPeriod.creditDisplayView ? ForecastCardPeriod.creditDisplayView(v) : v);
  // #2492: mark the credit feed whose own connection failed, or is at
  // least two days behind a proved peer. HELOC uses the same display rule.
  // All accounts quiet together get no mark. The close guard is independent.
  function staleCardIds(view, data) {
    const overlay = data?.liveOverlay, packet = overlay?.currentPeriodActuals, day = packet?.observationAsOf;
    if (view?.role !== 'active' || view.capturedClose) return new Set();
    const retained = overlay?.retainedRefresh, attempt = retained?.attempt;
    const iso = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
    const credit = row => ['revolving-credit', 'heloc'].includes(row.role);
    const ids = values => Array.isArray(values) ? values.filter(id => typeof id === 'string'
      && /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(id) && values.filter(other => other === id).length === 1) : [];
    const currentDay = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
      && value >= view.start && value <= view.end;
    // A retained complete picture must not take a held attempt's balances,
    // rows or coverage. Its proof of a failed provider connection is useful
    // only as an adornment, newer than the pictured observation.
    const freshRefusal = overlay?.applied === true && retained?.schema === 'atlas-latest-complete-refresh/v1'
      && retained.asOf === data.meta?.asOf && attempt?.source === 'provider' && attempt.qualified === false
      && iso(retained.observedAt) && iso(attempt.attemptedAt)
      && Date.parse(attempt.attemptedAt) > Date.parse(retained.observedAt);
    const bankFailed = freshRefusal && ['provider-unavailable', 'provider-request-timeout', 'live-refresh-timeout'].includes(attempt.reason);
    const failed = new Set(freshRefusal && iso(attempt.checkedAt)
      && Date.parse(attempt.checkedAt) > Date.parse(retained.observedAt)
      && Date.parse(attempt.checkedAt) <= Date.parse(attempt.attemptedAt) ? ids(attempt.failedCreditConnections) : []);
    // No complete picture? A dated failed observation may still carry just
    // its own connection IDs, without making the financial packet current.
    if (!retained && overlay?.applied === false && overlay.source === 'provider-observe:lunchmoney'
        && iso(overlay.fetchedAt) && currentDay(overlay.observedAsOf)) {
      for (const id of ids(overlay.failedCreditConnections)) failed.add(id);
    }
    if ((!bankFailed && !currentDay(day)) || !Array.isArray(packet?.syncEvidence)) return failed;
    const uniqueRows = packet.syncEvidence.filter(row => row && typeof row.id === 'string'
      && packet.syncEvidence.filter(other => other?.id === row.id).length === 1);
    if (!retained) for (const row of uniqueRows) {
      if (credit(row) && row.syncEvidence === 'failed' && row.reason === 'sync-status-failure' && row.fields?.status === true) failed.add(row.id);
    }
    const rows = uniqueRows.filter(row => row.syncEvidence === 'proven' && !row.reason
      && /^\d{4}-\d{2}-\d{2}$/.test(row.transactionSyncDay || '') && row.transactionSyncDay <= day);
    const latest = rows.reduce((a, row) => Math.max(a, Date.parse(row.transactionSyncDay)), -Infinity);
    for (const row of rows) if (credit(row) && (bankFailed || latest - Date.parse(row.transactionSyncDay) >= 2 * 86400000)) failed.add(row.id);
    return failed;
  }
  function read(ctx) {
    if (!ctx || typeof ctx !== 'object') return null;
    if (readings.has(ctx)) return readings.get(ctx);
    let out = null;
    const views = ctx.recommendation && Array.isArray(ctx.recommendation.payPeriodViews) ? ctx.recommendation.payPeriodViews : [];
    const view = drawn(views.find(v => v && v.start === ctx.selectedPeriodKey));
    const d = ctx.data;
    // The view's one card-target publication (desk ruling (E), #1573): Forecast builds it with the period and publishes it
    // as stackSummary.credit; the page never recomputes it.
    const result = view && view.stackSummary ? view.stackSummary.credit : null;
    if (result && Array.isArray(result.lines) && result.totals && d) {
      // Each line's name: its Lunch Money account's (StackBlocks.cardName), else Forecast's label.
      const name = line => window.StackBlocks && typeof window.StackBlocks.cardName === 'function'
        ? window.StackBlocks.cardName(d, line.id, line.label) : line.label;
      const stale = staleCardIds(view, d);
      out = { lines: result.lines.map(line => (line && typeof line === 'object'
        ? { ...line, label: name(line), ...(stale.has(line.id) ? { staleActivity: true } : {}) } : line)), totals: result.totals, view };
    }
    readings.set(ctx, out);
    return out;
  }
  const bar = (part, of, cls) => {
    const width = window.StackBlocks.barWidth ? window.StackBlocks.barWidth(part, of) : null;
    return width == null ? '' : `<span class="${cls}" aria-hidden="true"><i style="width:${(width * 100).toFixed(1)}%"></i></span>`;
  };
  // B5: the shell's one trust treatment, from the published trust of the figures printed (never inferred).
  const trustOf = figure => (figure && typeof figure === 'object' ? figure.trust : undefined);
  // The shell's one trust treatment (StackBlocks.estClass), now none (owner decision, Dale, 2026-11-23).
  const est = (view, ...trusts) => {
    const B = window.StackBlocks;
    const i = B.estClass ? trusts.findIndex(t => B.isEstimated(t, view)) : -1;
    return i >= 0 ? B.estClass(trusts[i], view) : '';
  };

  // Coverage is read only from the published check (minimumCovered.value): true, false, or null for 'unknown' or absent.
  // An unknown must read as neither covered nor short, so it prints no ✓ and no colour.
  // A published check counts only on trust the page may show: calculated or verified (plain) or estimated (soft). A check
  // whose trust is unavailable, unknown or any other word is no check: no green, no ✓, and it is not counted as covered.
  const COVERAGE_TRUST = ['calculated', 'verified', 'estimated'];
  const coverage = line => (line.minimumCovered && (line.minimumCovered.value === true || line.minimumCovered.value === false)
    && COVERAGE_TRUST.includes(line.minimumCovered.trust) ? line.minimumCovered.value : null);
  const dash = '<span class="stack-credit-dash" role="img" aria-label="not available">—</span>';
  // CORE1-r4 R18 (N2, owner amendment 3.6): a card row's side with no known activity prints $0, never a dash.
  const noActivity = cls => `<span class="${cls}" data-stack-credit-no-activity>${esc(progressMoney(0))}</span>`;
  // A published target of $0 that is $0 only because new charges are unknown (Forecast's new-charges-unavailable reason) is no
  // known target: it prints the dash, never "$0" (Dale, 2026-12-01: never a false zero). Every other target prints as
  // published, plain, with no symbol or word. Only the published reason and amount are read.
  const isUnknownZero = target => !!target && target.amount === 0 && Array.isArray(target.reasons)
    && target.reasons.includes('new-charges-unavailable');
  // A repayment figure that Forecast published as $0 only because its evidence is unavailable is no amount: a dash, never $0.
  // These are Forecast's own unavailable markers on a repayment: counted as zero for a withheld paying side, new charges not
  // known, or a paying account / side that was not observed or not covered. Proof reasons (no-confirmed-paying-side-payments)
  // keep an explicit $0 (an explicit zero stays real).
  const PLACEHOLDER_ZERO = ['paid-unavailable', 'paid-unavailable-counted-as-zero', 'new-charges-unavailable',
    'paying-side-coverage-incomplete', 'paying-account-not-observed'];
  const paidAmount = figure => (figure && figure.amount === 0 && Array.isArray(figure.reasons)
    && figure.reasons.some(reason => PLACEHOLDER_ZERO.includes(reason)) ? null : amountOf(figure));
  // CORE1-r4 R5 (REPRO3 RC1-RC5): the published field a card row prints as its paid side and its spent side is Forecast's one rule
  // (forecast-card-period.js creditDisplayKeys), stamped on the current period's lines as creditDisplay and read here, by the sheet,
  // the heading (Forecast's head totals read the same keys) and the waterfall. A line without the stamp keeps the incumbent order.
  // With payments from other own accounts, Forecast publishes the one figure of all of them (paidFromAnyAccount).
  const paidKey = line => (line.paidFromAnyAccount ? 'paidFromAnyAccount' : line.creditDisplay?.paid)
    || (line.confirmedPaymentTotal ? 'confirmedPaymentTotal' : line.paymentAboveSpending ? 'paymentAboveSpending' : 'currentPurchaseRepayment');
  const paidShown = line => line[paidKey(line)];
  const spentShown = line => (line.creditDisplay?.spent === 'displaySpent' ? line.displaySpent : line.spent);
  // A minimum is a supported amount only on a trust the page may show (calculated, verified or estimated); $0 is a real amount.
  const supportedAmount = figure => (figure && COVERAGE_TRUST.includes(figure.trust) ? amountOf(figure) : null);

  // One line, read for the row's figure "Paid back / Total to pay back" (OD-033, Dale, 2026-11-23). Only published values
  // are compared or printed; nothing is added or subtracted here:
  //   * X is Forecast's published paidBack: posted paying-account transfers naming this card for the period,
  //     or the HELOC's own posted payments; a dash when Forecast withholds it;
  //   * after the slash, Forecast's published target (OD-028);
  //   * X is green only when Forecast publishes targetCovered true and the period is not upcoming; otherwise plain ink;
  //   * the ✓ is the minimum covered (Dale: "once that minimum is paid I want a check mark").
  // Every figure displays the same way whatever its trust word (OD-034).
  function readLine(line, view) {
    const chargesUnavailable = line.targetCovered?.reasons?.includes('new-charges-unavailable') === true;
    const paid = amountOf(line.paid), spent = amountOf(line.spent), cv = coverage(line);
    // A published $0 minimum is nothing owed: it reads as "not due" (X alone), like Forecast's explicit
    // no-minimum-due-in-period. Any other null minimum (the bills split withheld, an unqualified amount, an absent field) is an
    // unavailable minimum, which prints a dash, never reassurance.
    const published = amountOf(line.minimum);
    const min = published === 0 ? null : published;
    const minReasons = line.minimum && Array.isArray(line.minimum.reasons) ? line.minimum.reasons : [];
    const notDue = published === 0 || (published == null && minReasons.includes('no-minimum-due-in-period'));
    // Zero omits the divisor, and null shows a dash. A lower-bound target keeps its published amount.
    const target = amountOf(line.target);
    const unknownZero = isUnknownZero(line.target);
    // An unknown zero is a dash, never an omitted divisor that reads as "nothing to repay".
    const out = { paid, spent, min, notDue, minOff: published == null && !notDue, target: target === 0 ? null : target,
      targetOff: target == null || unknownZero, x: null, paidPending: false, tone: '', ok: false, xSoft: '', minSoft: est(view, trustOf(line.minimum)),
      targetSoft: est(view, trustOf(line.target)), tickSoft: '', chargesUnavailable };
    // The ✓ shares the minimum-coverage evidence used by the header and the waterfall.
    if (min != null && cv === true) {
      out.ok = true;
      out.tickSoft = est(view, trustOf(line.minimumCovered), trustOf(line.minimum), trustOf(line.paidBack));
    }
    // OD-033: X reads Forecast's published paidBack. Green only when Forecast
    // publishes targetCovered true (paid back has reached the target), never from the minimum alone (Neon REPORT 4). No red:
    // what is left is the card's Still to pay back, in the Credit dropdown.
    const toward = paidAmount(line.paidBack);
    if (toward != null) out.x = toward;
    else if (line.cardActivityHold === true && (line.observedCharges?.amount > 0 || (line.independentSpend && spent > 0))) {
      // CR1: confirmedPaymentSent is NEVER the paid-back half (it establishes what was sent,
      // not how much was paid back). The row keeps the pair: paid dash, independently proved
      // charges as the divisor. The sent amount stays sheet detail only, never the pair.
      out.target = line.observedCharges?.amount ?? spent;
      out.targetOff = false;
      out.targetSoft = est(view, trustOf(line.spent));
    }
    out.paidPending = toward != null && Array.isArray(line.paidBack?.reasons) && line.paidBack.reasons.includes('includes-pending');
    const covered = line.targetCovered && line.targetCovered.value === true && COVERAGE_TRUST.includes(line.targetCovered.trust);
    if (out.x != null && !out.sentOnly && covered && line.status !== 'upcoming') out.tone = 'good';
    // Dale, 2026-12-08 (OD-028): a card's row asks "what was charged this period, and is it proved repaid", not "how far toward
    // the target". For a card (not the HELOC) X is Forecast's currentPurchaseRepayment and the divisor is the same period's
    // published spent. Either one unavailable is a dash, never a false zero; a held card keeps its own dash. The minimum,
    // the target and the carry are separate from spending progress.
    if (line.id !== 'heloc' && line.state !== 'not-a-spend-card' && !out.sentOnly) {
      // SEAM1-r4 (Manual p.5, p.17; TL3): an unproved allocation whose every payment is confirmed to this card shows the
      // payment total Forecast publishes (confirmedPaymentTotal), exactly as a payment above spending is shown.
      const payment = paidShown(line);
      const repaid = paidAmount(payment);
      out.exactPayment = !!(line.paymentAboveSpending || line.confirmedPaymentTotal);
      out.x = repaid;
      out.paidPending = false;
      out.xSoft = est(view, trustOf(payment));
      // A proved-zero card (spent published $0 with proof) divides by its published $0; an unproved spent stays a dash.
      // CORE1-r4 R2 (C4): the card's own published $0 (supported, no reasons) is its divisor under a shared refresh hold
      // too ("$paid / $0", "$0 / $0"); a dash only where the card's own spent is unknown.
      // CORE1-r4 R5 (RC2, RC3): the printed spent (an unknown-purpose card credit ignored); its proved $0 is the divisor too.
      const shownSpent = amountOf(spentShown(line));
      out.target = shownSpent != null && shownSpent > 0 ? shownSpent : publishedZeroSpent(line) || creditIgnoredZero(line) ? 0 : null;
      out.targetOff = shownSpent == null;
      out.targetSoft = est(view, trustOf(spentShown(line)));
      out.repaidCurrent = true;
      out.tone = repaid != null && spent != null && spent > 0 && repaid >= spent && line.status !== 'upcoming'
        && COVERAGE_TRUST.includes(trustOf(line.currentPurchaseRepayment)) && COVERAGE_TRUST.includes(trustOf(line.spent)) ? 'good' : '';
    }
    // The HELOC row reads "Paid / min." (v3.0): its divisor is the supported minimum. A supported $0
    // minimum prints $0; an absent or unsupported minimum prints a dash. CR1/SCR1: when the minimum
    // itself is the no-minimum-due null but Forecast's target proves the $0 (supported trust, no
    // reasons), that proved zero is the divisor — a missing minimum (target withheld) never becomes $0.
    if (line.id === 'heloc') {
      const minimum = supportedAmount(line.minimum);
      const provedZero = minimum == null && amountOf(line.target) === 0
        && COVERAGE_TRUST.includes(trustOf(line.target)) && !(line.target.reasons || []).length ? 0 : null;
      out.target = minimum != null ? minimum : provedZero;
      out.targetOff = out.target == null;
      out.targetSoft = est(view, trustOf(out.target === provedZero && provedZero != null ? line.target : line.minimum));
      out.minimumDivisor = true;
    }
    return out;
  }
  // X is named for a screen reader: "Paid back $20" (or "Paid back $20, payment pending" when it includes a pending
  // payment). The visible figure stays the number (with the pending ellipsis when pending); role="img" makes the name
  // the announcement.
  const xName = r => (r.x == null ? '' : 'Paid back '
    + paidMoney(r) + (r.paidPending ? ', pending' : '')); // CORE1-r4 R30 (M1)
  // Direction belongs on the transactions. Progress is an unsigned pair.
  const spentName = r => progressMoney(r.target, r.exactPayment || r.x == null || hidesShortfall(r.x, r.target));
  // The divisor's screen-reader name: "Spent $X" on a card's row, "Minimum $X" on the HELOC's divisor (its supported minimum).
  const divisorName = (r, onRow) => (onRow && r.rowTotal ? ` role="img" aria-label="Total ${esc(spentName(r))}"` : onRow && r.repaidCurrent ? ` role="img" aria-label="Spent ${esc(spentName(r))}"`
    : r.minimumDivisor ? ` role="img" aria-label="Minimum ${esc(spentName(r))}"` : '');
  const figureHtml = (r, onRow) => {
    // Class tokens only, from this file's fixed vocabulary: the tone ('', 'good', 'bad') and the shell's trust treatment
    // (StackBlocks.estClass: now always ''), never a published string.
    const tone = r.tone ? ` is-${r.tone}` : '';
    const xSoft = r.x == null ? '' : r.xSoft;
    const targetSoft = r.targetSoft;
    return (r.paidPending ? PENDING_MARK : '')
      + (r.x == null ? (r.held ? `<span class="stack-credit-x${tone}">${dash}</span>` : noActivity('stack-credit-x' + tone))
        : `<span class="stack-credit-x${tone}${xSoft}" role="img" aria-label="${esc(xName(r))}">${esc(paidMoney(r))}</span>`)
      + (r.target != null ? `<i class="stack-credit-of${targetSoft}"${divisorName(r, onRow)}> / ${esc(spentName(r))}</i>` : r.targetOff ? `<i class="stack-credit-of"> / ${r.held ? dash : noActivity('stack-credit-zero')}</i>` : '');
  };
  // Its screen-reader name says what the bare number measures (Atlas on #1454): "Last balance $X".
  // The visible text stays the number alone; role="img" makes the name the one announcement.
  const balanceMoney = line => {
    const value = amountOf(line.balance);
    return progressMoney(value, (value < 0 && value > -0.5) || roundedToZero(line.target?.overLimitBy));
  };
  const balanceAttrs = line => `role="img" aria-label="Last balance ${esc(balanceMoney(line))}"`;

  // Owner (Dale, 2026-12-10; #821 7573426758, 7573481997; B5 ruling #2307 7573909703): a card with no transaction feed, or a fed
  // card whose period spending is PROVED zero (published $0, no reasons, not held), has no paid back / spent pair to show. Its
  // right side is the card's already-published minimum for the period shown, with the page's existing word "Minimum" and no
  // tick or other status word, when one is due. With no minimum due, it shows its pair (v3.0): a proved zero prints $0 / $0,
  // an unproved card prints dashes. A dash when the minimum is unknown. A held or missing spent figure is not zero: that card
  // keeps its pair (and its hold). Read only; nothing is added or compared here.
  const publishedZeroSpent = line => amountOf(line.spent) === 0
    && COVERAGE_TRUST.includes(trustOf(line.spent)) && Array.isArray(line.spent.reasons) && line.spent.reasons.length === 0;
  const provedZeroSpent = line => line.cardActivityHold !== true && publishedZeroSpent(line);
  // CORE1-r4 R5 (RC3): a card whose only withheld spending is an unknown-purpose credit, with no purchases: a printed $0 (not held).
  const creditIgnoredZero = line => line.cardActivityHold !== true && line.creditDisplay?.spent === 'displaySpent' && amountOf(line.displaySpent) === 0;
  // A designated no-feed card is one whose spending Forecast does not publish; if it ever did, the card would be observed and print its pair.
  const unobservedNoFeed = line => line.noFeed === true && amountOf(line.spent) == null;
  const minimumOnlyRow = line => line.id !== 'heloc' && line.state !== 'not-a-spend-card' && line.cardActivityHold !== true
    && (unobservedNoFeed(line) || provedZeroSpent(line));
  function minimumFigureHtml(line, view) {
    const published = amountOf(line.minimum);
    const reasons = line.minimum && Array.isArray(line.minimum.reasons) ? line.minimum.reasons : [];
    if (published > 0) return `<span class="stack-credit-mn${est(view, trustOf(line.minimum))}">Minimum ${esc(progressMoney(published, hidesShortfall(amountOf(line.minimumPaid), published)))}</span>`;
    // No minimum due: the card's pair (a proved zero prints $0 / $0; an unproved card prints dashes, never $0). An unknown
    // minimum stays a dash.
    return published === 0 || (published == null && reasons.includes('no-minimum-due-in-period'))
      ? figureHtml(readLine(line, view), true) : dash;
  }
  // The card's reported balance under its name: the published fact at its own trust, never in the pair or a total. A card
  // with no published balance (another period, none reported) has no second line.
  const balanceLineHtml = (line, view) => amountOf(line.balance) != null
    ? `<small class="stack-credit-bal${est(view, trustOf(line.balance))}" data-stack-credit-row-balance ${balanceAttrs(line)}>${esc(balanceMoney(line))}</small>` : '';

  function holdNote(line, date) {
    if (line.independentSpend) return '';
    if (line.independentPurchaseProgress) return 'Unknown card not counted';
    if (line.cardActivityHold !== true) return '';
    return typeof line.cardActivityAsOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(line.cardActivityAsOf)
      ? 'As of ' + date(line.cardActivityAsOf) : '';
  }
  // CORE1-r4 R29 (C8): a current-period row prints Forecast's one published pair (line.creditRow) and nothing else: no "Minimum",
  // no single figure. A null side is a dash (a held card, or the paid side of an unproved bank-side payment); every other side is a
  // figure, $0 included. A figure with cents prints them here, inside the card; its head and the top card print whole dollars.
  function creditRowHtml(line, view) {
    const row = line.creditRow;
    const r = Object.assign(readLine(line, view), { x: row.paid, target: row.total, targetOff: row.total === null,
      held: row.paid === null || row.total === null, paidPending: false, exactPayment: true,
      repaidCurrent: false, minimumDivisor: false, rowTotal: true });
    return figureHtml(r, true);
  }
  // CORE1-r4 R29 (C8, clarification 3): the head is the sum of the rows (Forecast's rowTotals), in whole dollars.
  const rowTotalsHtml = rt => '<span class="stack-credit-figure stack-n" data-stack-credit-total>'
    + (rt.paid !== null ? '<span class="stack-credit-x">' + esc(pairMoney(rt.paid, rt.total)) + '</span>' : dash)
    + '<i> / ' + (rt.total !== null ? esc(pairMoney(rt.total, rt.paid)) : dash) + '</i></span>';
  function lineHtml(line, view, ctx) {
    const r = Object.assign(readLine(line, view), { held: line.cardActivityHold === true || !!view.capturedClose }); // CORE1-r4 R18 (N2); a saved close keeps no card figure: a dash
    // The HELOC prints its own Paid back over its supported minimum like every other line: a proved $0 with no minimum due
    // reads "$0 / $0" (the waterfall's parent row says the same). Only an unknown repayment or an absent minimum prints a dash.
    const progress = line.creditRow ? creditRowHtml(line, view) : minimumOnlyRow(line) ? minimumFigureHtml(line, view) : figureHtml(r, true);
    const star = line.staleActivity === true ? '<span data-card-activity-stale role="img" aria-label="card activity delayed">\u00a0*</span>' : '';
    return `<li><button class="stack-credit-line" type="button" data-stack-sheet="card:${esc(line.id)}">`
      + `<span class="stack-credit-name"><span class="stack-credit-top"><b>${esc(line.label)}${star}</b></span>`
      + balanceLineHtml(line, view)
      + '</span>'
      // The figure sits on the right, centred on the row, as in the design.
      + `<span class="stack-credit-fig stack-n">${progress}</span>`
      + `${CHEV}</button></li>`;
  }

  let open = false;
  function cardHtml(reading, ctx) {
    const t = reading.totals, view = reading.view;
    // One combined pair. Individual cards and subtotal membership belong
    // in the expanded list. Forecast owns both operands.
    const pb = t.currentRepaid && typeof t.currentRepaid === 'object' ? t.currentRepaid : null;
    const applied = pb && num(pb.amount) ? pb.amount : null;
    const paid = applied != null && num(t.currentPaidBack?.amount) ? t.currentPaidBack.amount : applied;
    const tg = t.currentSpent && typeof t.currentSpent === 'object' ? t.currentSpent : null;
    // The published total is printed as Forecast publishes it, except that a total of zero beside a card whose own published
    // target is an unknown zero is no known total: a dash, never "$0" (a presence check on the lines, never a sum).
    const unknownZero = isUnknownZero(tg) || (tg && tg.amount === 0 && reading.lines.some(line => line && line.id !== 'heloc' && !unobservedNoFeed(line) && isUnknownZero(line.target)));
    const target = tg && num(tg.amount) && !unknownZero ? tg.amount : null;
    const covered = applied != null && target != null && applied >= target && target > 0 && COVERAGE_TRUST.includes(pb.trust)
      && COVERAGE_TRUST.includes(tg.trust) && !reading.lines.some(line => line && line.status === 'upcoming');
    // A partial result (the head is withheld whole): Forecast's display-only subtotal over the cards with a fresh complete pair
    // (currentSubtotal), printed as the pair with a visible note naming those cards by the labels listed below. It is never a
    // total: no all-paid cue, no bar, and nothing is printed when Forecast publishes none (the dash stays).
    const sub = paid == null && target == null && t.currentSubtotal && typeof t.currentSubtotal === 'object' ? t.currentSubtotal : null;
    const subPaid = sub && sub.repaid && num(sub.repaid.amount) ? sub.repaid.amount : null;
    const subTarget = sub && sub.spent && num(sub.spent.amount) ? sub.spent.amount : null;
    // A zero from only the quiet cards cannot speak for purchases on
    // the excluded cards. Keep the named observation beneath the head.
    const quietOnly = subPaid === 0 && subTarget === 0;
    const subLabels = subPaid != null && subTarget != null && Array.isArray(sub.ids)
      ? sub.ids.map(id => reading.lines.find(line => line && line.id === id)).map(line => (line && typeof line.label === 'string' ? line.label.trim() : ''))
      : [];
    const subNote = subLabels.length && subLabels.every(Boolean)
      ? '<span class="stack-credit-subtotal" data-stack-credit-subtotal>' + (quietOnly
        ? '' : 'Subtotal for ' + subLabels.map(esc).join(', ')) + '</span>' : '';
    const holdDetail = view.role === 'active' && !view.capturedClose && view.stackSummary?.credit?.holdDetail;
    const only = holdDetail && !subNote && reading.lines.filter(l => l?.independentSpend && l.spent?.amount > 0);
    const pair = only?.length === 1 ? only[0] : null;
    const observed = holdDetail && view.stackSummary.credit.observedPair;
    // CR1: the paid-back / spent pair always shows on this head. Forecast's combined pair
    // (per-side supported sums; qualified unassigned counted ONCE in combined paid) takes
    // precedence whenever an unassigned amount exists or the whole-withhold pair is
    // unavailable. "Sent" (postedSent / confirmedPaymentSent) NEVER replaces the pair: the
    // unassigned amount is a breakdown note beside the pair, never added again.
    const creditPub = view.stackSummary.credit;
    const unassignedAmount = num(creditPub.unassignedConfirmed?.amount) && creditPub.unassignedConfirmed.amount > 0
      ? creditPub.unassignedConfirmed.amount
      : (num(creditPub.postedSent?.unassigned) && creditPub.postedSent.unassigned > 0 ? creditPub.postedSent.unassigned : null);
    const combPaid = num(t.combinedRepaid?.amount) ? t.combinedRepaid.amount : null;
    const combSpent = num(t.combinedSpent?.amount) ? t.combinedSpent.amount : null;
    const useCombined = (unassignedAmount != null && combPaid != null)
      || (paid == null && target == null && (combPaid != null || combSpent != null))
      // SEAM1-r4 (TL3): the headline sums the rows when a row shows a confirmed payment total.
      || (paid == null && combPaid != null && t.combinedRepaid?.paymentTotals === true)
      // CORE1-r4 R8 (TL decision 2): a no-feed card's printed posted payment is in the combined paid side only.
      || (combPaid != null && t.combinedRepaid?.noFeedPaid === true);
    const headPaid = useCombined ? combPaid : paid;
    const headSpent = useCombined ? combSpent : target;
    // The unassigned note breaks down the shown combined paid figure; when that figure is
    // withheld (e.g. an unidentified reversal), no note implies inclusion (drawer rows remain).
    // A shown subtotal pair also carries the note (its repaid side excludes the unassigned).
    const unassignedNote = unassignedAmount != null && (headPaid != null || (subNote && !quietOnly && subPaid != null))
      ? '<small>' + esc(pairMoney(unassignedAmount)) + ' unassigned</small>' : '';
    const combinedNote = useCombined && (t.combinedSpent?.partial || t.combinedRepaid?.partial) ? '<small>Subtotal</small>' : '';
    const paidClass = 'stack-credit-x' + (covered && !useCombined ? ' is-good' : '');
    // The bar shows the ratio its heading prints (OD-052): the sum of the rows where the heading is that sum.
    const [barPaid, barTotal] = t.rowTotals ? [t.rowTotals.paid, t.rowTotals.total] : [applied, target];
    // The amounts switch on a tap to what is left on the rows, Forecast's own figure (totals.rowsLeft), or to a dash where it has none.
    const subtotal = !t.rowTotals && headPaid == null && headSpent == null && subNote && !quietOnly;
    const [part, whole] = t.rowTotals ? [t.rowTotals.paid, t.rowTotals.total] : headPaid != null || headSpent != null ? [headPaid, headSpent]
      : subtotal ? [subPaid, subTarget] : [null, observed ? observed.charged : pair ? pair.spent.amount : null];
    const amounts = figure => (window.StackBlocks.headAmounts ? window.StackBlocks.headAmounts('credit', figure,
      { name: 'Credit', part, whole, still: num(t.rowsLeft) ? t.rowsLeft : null, did: 'paid back' }) : figure);
    // The button that opens the card lies over the whole head, under the one on the amounts: a button cannot hold another.
    return `<section class="stack-credit${open ? ' is-open' : ''}" data-stack-credit>`
      + `<div class="stack-credit-head"><button class="stack-credit-toggle" type="button" data-stack-credit-toggle aria-expanded="${open}"`
      + ' aria-label="Credit paid back / spent this pay period"></button>'
      + '<span class="stack-credit-hd"><span class="stack-credit-title">Credit</span>'
      + '<span class="stack-credit-sr">paid back / spent this pay period</span>'
      + amounts(t.rowTotals ? rowTotalsHtml(t.rowTotals) : headPaid != null || headSpent != null
        ? `<span class="stack-credit-figure stack-n" data-stack-credit-total>${headPaid != null ? `<span class="${paidClass}">${esc(pairMoney(headPaid, headSpent))}</span>` : dash}`
          + (headSpent != null ? `<i> / ${esc(pairMoney(headSpent, headPaid))}</i>` : `<i> / ${dash}</i>`) + combinedNote + unassignedNote + '</span>'
        : subtotal
          ? `<span class="stack-credit-figure stack-n" data-stack-credit-total data-stack-credit-partial><span class="stack-credit-x">${esc(pairMoney(subPaid, subTarget))}</span><i> / ${esc(pairMoney(subTarget, subPaid))}</i> <small>Subtotal</small></span>`
          : observed ? '<span class="stack-credit-figure stack-n" data-stack-credit-total data-stack-credit-observed>'
            + dash + '<i> / ' + esc(pairMoney(observed.charged))
            + '</i><small>charges · subtotal</small>' + unassignedNote + '</span>'
          : pair ? '<span class="stack-credit-figure stack-n" data-stack-credit-total data-stack-credit-observed>'
            + dash + '<i> / ' + esc(pairMoney(pair.spent.amount))
            + '</i><small>' + esc(pair.label) + ' · subtotal</small>' + unassignedNote + '</span>'
          : '<span class="stack-credit-figure stack-n" data-stack-credit-total data-unpublished>— / —</span>')
      + (subtotal ? unassignedNote : '') + '</span><span class="stack-credit-go">' + CHEV + '</span></div>'
      // A bar with no ratio to draw (a side withheld, or nothing to pay back) is an empty track, never a guessed fill.
      + (bar(barPaid, barTotal, 'stack-credit-bar')
        || '<span class="stack-credit-bar" aria-hidden="true"><i style="width:0%"></i></span>')
      + `<div class="stack-credit-exp"${open ? '' : ' inert'}><div>` + (t.rowTotals ? '' : subNote)
      + '<ul class="stack-credit-list">'
      + reading.lines.filter(Boolean).map(line => lineHtml(line, view, ctx)).join('') + '</ul>'
      + paymentExceptions(view.stackSummary?.credit?.unconfirmedPayments, unassignedAmount) + '</div></div></section>';
  }

  function paymentExceptions(payments, unassigned) {
    // CR1 (PW3): silent unassigned rows stay visible even when postedSent is suppressed;
    // visibility never depends on the postedSent gate.
    const issues = (Array.isArray(payments) ? payments : []).filter(p => p && num(p.amount) && p.ownMove !== true);
    if (!issues.length) return '';
    const when = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    return '<details class="stack-credit-issues" data-stack-unconfirmed-payments><summary>Unknown card</summary>'
      + issues.map(p => {
        const name = p.name || 'Card payment', label = p.amount < 0 ? 'Reversal' : window.DisplayName?.wordsHtml(name, esc) ?? esc(name); // named plainly, with no explanation on the page; the reason stays in the data
        const time = Date.parse(p.date + 'T12:00:00Z');
        return '<p>' + (Number.isFinite(time) ? esc(when.format(time)) + ' · ' : '') + label + ' ' + esc(progressMoney(p.amount, true)) + '</p>';
      }).join('') + '</details>';
  }

  function cardTransactionsHtml(line, tx, h) {
    const { esc: escape, txMoney, date: formatDate } = h;
    const paymentTitle = window.DisplayName && window.DisplayName.CARD_PAYMENT_TITLE;
    // A published row has its final name; `itemNamed` says that an item text gave it.
    const chargeName = t => {
      const label = t.itemNamed === true || !window.DisplayName ? escape(t.name || '') : t.unnamed === true && t.name === 'Transaction' ? 'Unknown' : window.DisplayName.purchaseHtml({ displayedPayee: t.name, unnamed: t.unnamed, amount: t.amount }, '', escape);
      return label;
    };
    const heading = '<h4 class="stack-sheet-txh" aria-label="Card transactions">Transactions</h4>';
    const item = (t, payer = false) => {
      // Paying-side rows carry no ledger text.
      const printed = txMoney(t.amount);
      const shown = payer ? '+' + printed : t.payment ? printed.replace(/^−/, '+') : printed;
      return `<li class="${payer ? 'is-sent' : t.payment ? 'is-pay' : ''}${t.pending ? ' is-pending' : ''}">`
        + `<span class="stack-sheet-txd">${escape(formatDate(t.date))}</span><span class="stack-sheet-txl">`
        + `${t.pending ? PENDING_DOT : ''}${payer ? 'Payment sent' : t.payment && t.amount < 0 ? escape(paymentTitle || t.name || '') : chargeName(t)}</span>`
        + `<span class="stack-sheet-txa stack-n">${escape(shown)}</span></li>`;
    };
    // CORE1-r4 R10b (L3, owner decision): newest first; rows of one day keep their published order.
    const newest = rows => rows.map((row, i) => ({ row, i, d: String(row && row.date || '') }))
      .sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : a.i - b.i)).map(entry => entry.row);
    const list = (rows, payer = false) => rows.length ? '<ul class="stack-sheet-tx">' + newest(rows).map(t => item(t, payer)).join('') + '</ul>' : '';
    const activity = line.activity;
    // Saved lines from before D10 do not have a payer list. Don't manufacture one
    // from their card receipts, or claim they establish the current movements.
    if (!activity) return heading + (line.cardActivityHold === true
      ? '<p>' + dash + '</p>' + (tx.length ? '<details><summary>Earlier</summary>' + list(tx) + '</details>' : '')
      : list(tx));
    const paymentsAdvanced = activity.paymentsAsOf && activity.paymentsAsOf !== activity.asOf;
    const dated = line.activityObservedAt && !line.cardActivityHold && activity.asOf
      ? '<p>' + (paymentsAdvanced ? 'Charges as of ' : 'As of ') + escape(formatDate(activity.asOf)) + '</p>' : '';
    // ONE list in date order (owner, 2026-12-10): the card's published charges, attributed posted payments and pending
    // payments, interleaved by date, a posted row before a pending one on the same day, otherwise the order Forecast
    // published (charges, then payments). Only the order is the page's; every row and amount is Forecast's. A withheld
    // side keeps its dash line, so the list never looks complete when one side is missing. Card-side evidence is not
    // part of this list and has no section here.
    const pending = Array.isArray(activity.pendingPayments) ? activity.pendingPayments.map(row => ({ ...row, pending: true })) : [];
    const entries = [];
    const add = (rows, payer, group) => Array.isArray(rows) && rows.forEach(row => entries.push({ row, payer, group }));
    add(activity.charges, false, 0);
    if (!line.cardActivityHold && line.creditDisplay?.spent === 'displaySpent')
      add(activity.displayRefunds, false, 0); // canonical same-card display only, never a payment
    // A return is neither a purchase nor another outgoing payment.
    add(activity.cardSide?.filter(row => row.kind === 'payment-return')
      .map(row => ({ ...row, name: 'Payment returned' })), false, 1);
    add(activity.cardSide?.filter(row => row.kind === 'payment-return-conflict')
      .map(row => ({ ...row, name: 'Payment return' })), false, 1);
    add(activity.payments, true, 1);
    add(activity.otherAccounts, true, 1);
    add(pending, true, 2);
    const day = entry => String(entry.row && entry.row.date || '');
    // CORE1-r4 R10b (L3, owner decision): newest day first; within a day the order is unchanged (posted before pending, then group).
    entries.sort((a, b) => day(b).localeCompare(day(a)) || (a.row.pending === true) - (b.row.pending === true) || a.group - b.group);
    const withheld = (Array.isArray(activity.charges) ? '' : '<p>' + dash + '</p>')
      + (Array.isArray(activity.payments) ? '' : '<p>' + dash + '</p>');
    const none = !entries.length && !withheld
      ? '<p>Nothing yet</p>' : '';
    return `<section data-credit-activity="transactions">${heading}${dated}`
      + (entries.length ? '<ul class="stack-sheet-tx">' + entries.map(entry => item(entry.row, entry.payer)).join('') + '</ul>' : '')
      + withheld + none + '</section>';
  }
  // HELOC "Still owing" on its minimum: the published remainder when one is reported as an amount. When none is reported and
  // the supported minimum is $0, nothing of the minimum is owed: $0. Otherwise the remainder as published (a dash if unknown).
  // CR1/SCR1: the HELOC's proved-$0 minimum when line.minimum is the no-minimum-due null but
  // the published target proves $0 (supported trust, no reasons); null when the minimum is
  // genuinely missing (target withheld) — never a fabricated zero.
  const helocProvedZeroMinimum = line => supportedAmount(line.minimum) == null && amountOf(line.target) === 0
    && COVERAGE_TRUST.includes(trustOf(line.target)) && !(line.target.reasons || []).length
    ? { amount: 0, trust: line.target.trust, reasons: [] } : null;
  const helocStillOwing = line => amountOf(line.minimumRemainder) == null
    && (supportedAmount(line.minimum) === 0 || helocProvedZeroMinimum(line))
    ? { amount: 0 } : line.minimumRemainder;
  // Only Forecast supplies the three figures. A missing operand stays
  // unavailable, even when another part of the card is known.
  function sheetHtml(line, h, view) {
    const { esc: escape, date: formatDate, head } = h;
    // #2806: a saved period's row can be proved from its own retained
    // readings although today's charge and repayment fields are withheld.
    // Read that exact pair, not a newer allocation. It does not prove the
    // full debt still owing, or the missing transaction list.
    if (view?.capturedClose && line.creditRow && ['spent', 'minimum'].includes(line.closedSheet)) {
      const row = line.creditRow;
      const item = (label, value) => `<div><dt>${escape(label)}</dt><dd class="stack-n">${num(value) ? escape(progressMoney(value, true)) : dash}</dd></div>`;
      return head('Credit', line.label || '') + '<dl>'
        + item(line.closedSheet === 'minimum' ? 'Minimum' : 'Spent', row.total)
        + item('Paid back', row.paid) + item('Still owing', line.id === 'heloc' && line.closedSheet === 'minimum' && num(row.total) && num(row.paid)
          ? Math.max(0, Math.round(row.total * 100) - Math.round(row.paid * 100)) / 100 : null) + '</dl>'
        + (line.id === 'heloc' ? '' : cardTransactionsHtml(line, Array.isArray(line.transactions) ? line.transactions : [], h));
    }
    // A repayment that Forecast counted as zero only because it was unavailable is a dash here too, never $0 (the row's rule).
    const unnamedReturn = line.id !== 'heloc' && ['payment-direction-unresolved', 'card-payment-destination-unconfirmed'].every(why => line.minimumCovered?.reasons?.includes(why)); // a return that names no card: a dash, never a guess
    const repaidFigure = figure => (unnamedReturn || paidAmount(figure) == null ? { amount: null } : figure);
    const payment = repaidFigure(paidShown(line));
    // CORE1-r4 R5 (RC4; C2 extended): Still owing is max(0, printed Spent (or Charges) - printed Paid back), in cents, when both
    // print as numbers, and a dash otherwise. It never prints another figure (the purchase remainder, stillToPayBack or the card's
    // Credit deduction, the SEAM1-r5 fallback removed). Display only: no published figure is read differently or changed. The
    // minimum-only and HELOC sheets keep their own Still owing on the minimum (below).
    const spentPrinted = line.observedCharges || spentShown(line);
    const spentCents = num(amountOf(spentPrinted)) ? Math.round(amountOf(spentPrinted) * 100) : null;
    const paidCents = num(amountOf(payment)) ? Math.round(amountOf(payment) * 100) : null;
    // The card's own total can hold more than this period's spending: earlier purchases not yet repaid, and the amount over the
    // limit. Each has its own row, and Still owing then reads what Forecast says is left of that total when it is the larger, so the
    // sheet never says $0 owing beside a card that owes money. Forecast's owing counts unpaid purchases or the rest of the minimum,
    // the larger and never both (amendment 3.8). Unknown stays a dash; nothing is added here.
    const positive = amount => (num(amount) && amount > 0 ? { amount, trust: trustOf(line.target) } : null);
    const earlier = line.cardActivityHold === true ? null : positive(line.target?.priorPurchaseRemaining);
    const over = positive(line.target?.overLimitBy);
    const still = line.stillOwingShown || line.stillToPayBack, whole = num(still?.owing) ? { ...still, amount: still.owing } : still;
    const wholeTotal = amountOf(whole);
    // Earlier purchases Forecast counts or still has to confirm, with no amount left published: a $0 would be a guess.
    const unsettled = wholeTotal == null && (line.target?.priorPurchaseRepayment > 0
      || (line.target?.reasons || []).includes('previous-card-purchases-to-confirm'));
    const owing = own => {
      const left = amountOf(own);
      if (!earlier && !over) {
        // The total included earlier purchases a payment has since reached: what is left of it is still owed.
        const rest = line.target?.priorPurchaseRepayment > 0 && left != null && wholeTotal > left;
        return rest ? whole : unsettled && left === 0 ? { amount: null } : own;
      }
      if (wholeTotal != null) return left != null && left >= wholeTotal ? own : whole;
      return earlier || left === 0 ? { amount: null } : own;
    };
    // Known purchases beside a movement nobody can name: what is still owed can be more, so it stays unknown.
    const partSpent = spentPrinted?.reasons?.includes('card-movement-unconfirmed') === true;
    const ownLeft = owing({ amount: spentCents != null && paidCents != null && !partSpent ? Math.max(0, spentCents - paidCents) / 100 : null });
    const loan = line.id === 'heloc';
    const onlyMinimum = loan || (minimumOnlyRow(line) && amountOf(line.minimum) > 0);
    // #2806 (6): a statement payment sent before this period opened has
    // already repaid the card; it belongs to the earlier period. For an
    // active row, use the minimum still open at the start of this period
    // (the row's own total on a minimum-only card), and its own payment
    // reading, never the occurrence's cumulative minimumPaid. The same
    // remaining minimum is the floor for a card with current purchases.
    // A saved or finished period keeps its existing renderer.
    const earlyMinimum = !loan && line.state !== 'not-a-spend-card' && !line.cardActivityHold && view?.role === 'active' && !view.capturedClose
      && num(line.minimumPaidBefore) && line.minimumPaidBefore > 0 && amountOf(line.minimum) != null && num(line.creditRow?.total)
      ? { ...line.minimum, amount: onlyMinimum ? line.creditRow.total
        : Math.max(0, Math.round((amountOf(line.minimum) - line.minimumPaidBefore) * 100) / 100) } : null;
    const sheetMinimum = earlyMinimum || line.minimum;
    // A payment that names this card and is still pending counts here as on the row: paid back, and off what is still owing.
    const waiting = loan ? null : line.paidFromAnyAccount ? line.paidFromAnyAccount : line.creditDisplay?.paid === 'paidBack' && line.paidBack?.reasons?.includes('includes-pending') ? line.paidBack : null;
    const due = amountOf(sheetMinimum), rest = amountOf(line.minimumRemainder), sent = waiting && amountOf(repaidFigure(waiting));
    const minimumLeft = [due, rest, sent].every(num) ? { ...line.minimumRemainder, amount: Math.min(rest, Math.max(0, Math.round((due - sent) * 100) / 100)) } : line.minimumRemainder;
    const paidPrinted = !onlyMinimum || earlyMinimum ? payment : repaidFigure(loan && amountOf(line.minimumPaid) == null ? line.paidBack : (!loan && (waiting || line.confirmedPaymentTotal || (line.noFeed && ['postedPaymentSent', 'paidBack'].includes(line.creditDisplay?.paid) && line[line.creditDisplay.paid]))) || line.minimumPaid);
    // #2577: the lines give the total. Earlier purchases are printed as they stood before this period's payments, Paid back takes them
    // off once, and what is left is the larger of all purchases and the minimum (amendment 3.8) less that. Read only beside a total
    // Forecast knows, never above it, and never below what is still open of the minimum or over the limit. No published figure changes.
    const inCents = figure => (num(amountOf(figure)) ? Math.round(amountOf(figure) * 100) : null);
    const before = !loan && line.cardActivityHold !== true && !partSpent && wholeTotal != null ? positive(line.target?.priorPurchaseRepayment) : null;
    // Outside the active early-minimum projection, Paid back can include an earlier payment already off the earlier purchases.
    const repaidCents = onlyMinimum && !earlyMinimum && !waiting && !line.confirmedPaymentTotal ? null : inCents(paidPrinted), dueCents = inCents(sheetMinimum) || 0;
    const bought = before && spentCents != null && repaidCents != null ? inCents(before) + spentCents : null;
    const lineLeft = bought == null ? null : Math.max(0, Math.max(bought, dueCents) - repaidCents, inCents(minimumLeft) || 0, inCents(over) || 0);
    const byLines = lineLeft != null && lineLeft <= inCents(whole);
    const opening = byLines && (earlier || bought >= dueCents) ? before : earlier;
    const sheetLeft = byLines ? { ...whole, amount: lineLeft / 100 } : onlyMinimum ? (loan ? helocStillOwing(line) : owing(minimumLeft)) : ownLeft;
    const together = [spentPrinted, payment, byLines ? sheetLeft : ownLeft, opening, over].filter(Boolean).map(amountOf);
    const exact = together.every(num) && together.some(n => !Number.isInteger(n));
    const item = (label, figure) => {
      const value = amountOf(figure);
      return `<div><dt>${escape(label)}</dt><dd class="stack-n">${value == null ? dash : escape(exact
        ? window.StackBlocks.money(value, { fixedCents: true }) : progressMoney(value, true))}</dd></div>`;
    };
    const tx = Array.isArray(line.transactions) ? line.transactions : [];
    // Forecast gives no amount over the limit where it does not know one, so its own line prints it although the card's total is withheld
    // (#2742). Nothing else reads it from there.
    const overShown = over && amountOf(over) == null ? { ...over, trust: 'estimated' } : over;
    const extra = (opening ? item('Earlier purchases to repay', opening) : '') + (over ? item('Over the limit by', overShown) : '');
    const rows = onlyMinimum
      ? item('Minimum', loan ? (line.minimum && amountOf(line.minimum) != null ? line.minimum : helocProvedZeroMinimum(line) || line.minimum) : sheetMinimum) + item('Paid back', paidPrinted) + extra + item('Still owing', sheetLeft)
      : (!line.observedCharges ? item('Spent', spentShown(line)) + item('Paid back', payment)
        : item('Charges', line.observedCharges) + item('Paid back', payment))
        + extra + item('Still owing', sheetLeft);
    return head('Credit', line.label || '')
      + (line.cardActivityHold === true && holdNote(line, formatDate) ? '<p>' + escape(holdNote(line, formatDate)) + '</p>' : '')
      + '<dl>' + rows
      + (amountOf(line.confirmedPaymentSent) > 0 && amountOf(line.confirmedPaymentSent) !== amountOf(payment)
        ? item('Payment sent', line.confirmedPaymentSent) : '') + '</dl>'
      + (loan ? '' : cardTransactionsHtml(line, tx, h));
  }

  window.StackCredit = {
    read,
    line: (ctx, id) => { const r = read(ctx); return r ? r.lines.find(l => l && l.id === id) || null : null; },
    view: ctx => { const r = read(ctx); return r ? r.view : null; },
    sheetHtml,
  };

  let listening = null;
  window.StackBlocks.register('credit', (container, ctx) => {
    const reading = read(ctx);
    container.innerHTML = reading ? cardHtml(reading, ctx) : '';
    if (listening !== container && container.addEventListener) {
      listening = container;
      container.addEventListener('click', event => {
        const toggle = event.target && event.target.closest && event.target.closest('[data-stack-credit-toggle]');
        if (!toggle) return;
        open = !open;
        const section = container.querySelector('[data-stack-credit]');
        if (!section) return;
        section.classList.toggle('is-open', open);
        toggle.setAttribute('aria-expanded', String(open));
        const exp = section.querySelector('.stack-credit-exp');
        if (exp) exp.toggleAttribute('inert', !open);
      });
    }
  });
})();
