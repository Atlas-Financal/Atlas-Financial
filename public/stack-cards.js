/* Stack page: the Bills, Budget and Savings cards (behind ?view=stack only).
 *
 * Presentation only. Every printed amount is a value Forecast published,
 * printed as given (lesson L-001): no sums, differences or percentages of
 * money here (what a tap on a head's amounts shows is the shell's: StackBlocks.headAmounts). A figure that is not published (null, missing, not a finite
 * number) prints nothing, never $0. A bar width may use a ratio computed only
 * for drawing; it is never printed.
 *
 * Styles live in stack-cards.css (linked by the shell under ?view=stack).
 *
 * Reads, from the selected pay period view:
 *   stackSummary.bills.other                           (#1426)
 *   bills[].stackBillPart / .stackBillAmount  Forecast's own place for each row in that split and the amount it
 *     counts there: a card lists exactly its part's rows, so its rows add up to its head. A row with no mark is
 *     not listed (Forecast marks no row when it cannot say), never placed by a rule of this page.
 *   bills[].stackBillPaymentEvidence / .stackBillAmountTrust  the payment evidence and the counted amount's trust
 *   bills[].stackBillPaid  Forecast's paid check (stackBillPaidEvidence: 'posted-equal' (#1465) or 'posted-verified'
 *                          (Grok Bot's "bill verified" note)), the rows stackSummary.bills.paid sums
 *   stackSummary.bills.paid / .paidTrust  the Bills head's paid figure (Dale 2026-11-20 "bills needs the paid/owed")
 *   budgetProgress.household.actual.amount / .planned.amount      (existing)
 *   budgetProgress.household.knownSubtotal.amount  BUD-F3's known-rows subtotal (DS3c): the Budget head's
 *     subtotal when the complete actual is unknown; rendered only when Forecast publishes it
 *   stackSummary.surplus.terms.household / .budgetReserve / budgetHold   the Budget reserve:
 *     the same folded Budget figure the waterfall's Budget line prints (OD-095) — the surplus
 *     term when published, the folded reserve a withheld surplus carries, else the hold itself
 *   householdBudget[] rows: label, spent, planned                 (existing)
 *   stackSummary.savings.items[] {label, saved, needed, trust} and .totals {balance, saved, needed, unallocated,
 *     trust, reasons[]}  (owner rule 2026-11-20: the balance poured nearest due first; plain numbers or null)
 *   stackSummary.billsAccount {status, reason, now {amount, asOf, reason}, transactions[] {id, label, date, amount,
 *     direction, pending, trust}}  the Bills account card (Dale's decision recorded on #821; lead brief #1620 7181064255)
 */
(function (root) {
  'use strict';


  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  // Formatting only: the page's one money format (StackBlocks.money, whole dollars); null for an unpublished amount.
  function money(v) {
    return isNum(v) ? root.StackBlocks.money(v) : null;
  }
  // One side of a pair (a head, a category, a goal), with its other side: whole dollars, cents only where the two differ but round alike.
  function pairMoney(v, beside) {
    return isNum(v) ? root.StackBlocks.pairMoney(v, beside) : null;
  }

  // Forecast's trust word travels with its figure (CLAUDE.md: tag every figure). Only
  // 'estimated' needs a mark; 'unavailable' figures are null and print nothing.
  // The page carries no text label (owner decision): the mark is visual only.
  // B5: the shell's one rule (StackBlocks.isEstimated): a figure is soft when its published trust is estimated, or
  // when the selected pay period is projected (estView, set for the duration of one build).
  var estView = null;
  // The ctx of the build in progress (set for the duration of one build), so a bill row can ask its sheet what it shows.
  var buildCtx = null;
  function isEst() {
    var sb = root.StackBlocks;
    if (!sb || typeof sb.isEstimated !== 'function') return false;
    if (sb.isEstimated(null, estView)) return true;
    for (var i = 0; i < arguments.length; i++) if (sb.isEstimated(arguments[i], null)) return true;
    return false;
  }
  // A budget category's printed amounts, by Forecast's budget-row semantics (the shell's one reader).
  function budgetEst(c) {
    var sb = root.StackBlocks;
    var t = sb && typeof sb.budgetTrust === 'function' ? sb.budgetTrust(c) : {};
    return { spent: isEst(t.spent), planned: isEst(t.planned) };
  }
  // The look of an estimated figure: the shell's one treatment (StackBlocks.estClass), now none (owner decision, Dale,
  // 2026-11-23: no estimate styling). estAttr is the same for a bare element: empty when the treatment is none.
  function estCls(on) { var sb = root.StackBlocks; return on && sb && typeof sb.estClass === 'function' ? sb.estClass('estimated', null) : ''; }
  function estAttr(on) { var c = estCls(on).trim(); return c ? ' class="' + c + '"' : ''; }
  // A bill's printed name: the shell's one rule (StackBlocks.billName), or the label as given.
  function billName(label) {
    var sb = root.StackBlocks;
    return sb && typeof sb.billName === 'function' ? sb.billName(label) : (typeof label === 'string' ? label : '');
  }

  // A bar's fill as a CSS percentage, from the shell's one shared drawing ratio (StackBlocks.barWidth, 0 to 1,
  // or null for no bar). Drawing only; never printed.
  function fill(part, whole) {
    var sb = root.StackBlocks;
    var r = sb && typeof sb.barWidth === 'function' ? sb.barWidth(part, whole) : null;
    return r == null ? 0 : r * 100;
  }

  function selectView(ctx) {
    var rec = ctx && ctx.recommendation;
    var views = rec && Array.isArray(rec.payPeriodViews) ? rec.payPeriodViews : [];
    var key = ctx ? ctx.selectedPeriodKey : null;
    if (key == null) return null;
    for (var i = 0; i < views.length; i++) {
      var v = views[i];
      if (v && v.start === key) return v; // key contract: the period's start date, 'YYYY-MM-DD'
    }
    return null;
  }

  function get(o, path) {
    for (var i = 0; i < path.length; i++) {
      if (o == null || typeof o !== 'object') return undefined;
      o = o[path[i]];
    }
    return o;
  }

  // The Bills card's published rows, in Forecast order.
  function stackBillRows(view) {
    return (Array.isArray(view.bills) ? view.bills : []).filter(function (r) { return r && r.stackBillPart === 'other'; });
  }

  function strip(kind, title, sub, figure, figureOf, width, body, sep, tail, est, dash, srSub, noBar, marker, tap) {
    var f = figure == null && figureOf == null
      ? (dash ? '<span class="sc-f">' + DASH + '</span>' : '')
      : '<span class="sc-f' + estCls(est) + '">' + (figure == null ? DASH : esc(figure))
        + (figureOf == null ? '' : (kind === 'billsacct' ? '<i data-stack-current-label>' : '<i>') + (sep || ' / ') + esc(figureOf) + (tail || '') + '</i>') + '</span>';
    // Two amounts, or the dash that stands for them, switch to what is left on a tap; one amount alone has nothing to switch to.
    var turns = tap && f && (figure == null || figureOf != null) && root.StackBlocks.headAmounts;
    // The head's own name is what it was, without the button's words.
    var name = turns ? ' aria-label="' + esc([title, sub, srSub, (figure == null ? DASH : figure) + (figureOf == null ? '' : ' / ' + figureOf)].filter(Boolean).join(' ')) + '"' : '';
    if (turns) f = root.StackBlocks.headAmounts(kind, f, Object.assign({ name: title }, tap));
    // The bar sits in the head (always visible, closed or open), full width under the title and figure; an unpublished
    // figure draws an empty track, never a guessed fill.
    var bar = noBar ? '' : '<span class="sc-bar' + (figure == null ? '' : estCls(est)) + '" aria-hidden="true"><i style="width:' + width + '%"></i></span>';
    return '<details class="sc-card sc-' + kind + '" data-stack-card="' + kind + '" style="--sc-k:var(--sc-' + kind + ')">' +
      '<summary aria-expanded="false"' + name + '><span class="sc-t">' + esc(title) + '</span>' + (sub ? '<span class="sc-s">' + esc(sub) + '</span>' : '') + (srSub ? '<span class="sc-sr">' + esc(srSub) + '</span>' : '') + f +
      '<span class="sc-go" aria-hidden="true">' + CHEV + '</span>' + bar + (marker || '') + '</summary>' + body + '</details>';
  }

  // Tappable by attribute only; the shell's sheet owns what opens. A row without
  // the ids to name its target carries no attribute.
  function sheetAttrs(target) {
    return target ? ' data-stack-sheet="' + esc(target) + '" role="button" tabindex="0"' : '';
  }
  function billTarget(kind, r) {
    return r && r.id != null && r.date != null ? kind + ':' + r.id + '@' + r.date : null;
  }

  var DASH = '\u2014';
  var DASH_NA = '<span role="img" aria-label="not available">' + DASH + '</span>';
  // The round go button on every card head: a chevron that turns when the card is open.
  var CHEV = '<svg class="sc-chev" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 2.5 9.5 7 5 11.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  // The row's chevron, on every row that opens a sheet (static: it does not turn like the card's go button).
  var RCV = '<svg class="sc-cv" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 2.5 9.5 7 5 11.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  // A bill row (owner decision, Dale 2026-11-20 on #1465: "a check for confirmed and no check for not confirmed"):
  // the item, the amount Forecast counted, and the check only for a confirmed payment, a posted payment exactly the
  // amount shown (stackBillPaymentEvidence 'posted-equal'). A pending, differing or unmatched payment shows no check and
  // the amount is named as the plan ("Planned $X"), or, for a differing posted payment, "$X, payment not confirmed". No status word is visible. An unpublished amount is a dash, never a zero.
  // True when the row's tap-in sheet headline prints this row's amount and draws it soft: the sheet carries its estimate.
  function sheetMarks(r, target) {
    var sheet = root.StackSheet, sb = root.StackBlocks;
    if (!target || !buildCtx || !sheet || typeof sheet.billHeadline !== 'function' || !sb || typeof sb.isEstimated !== 'function') return false;
    var h = sheet.billHeadline(buildCtx, r);
    return !!h && isNum(h.amount) && isNum(r.stackBillAmount) && Math.round(h.amount * 100) === Math.round(r.stackBillAmount * 100)
      && sb.isEstimated(h.trust, estView);
  }
  function billPaymentMark(r) {
    var evidence = r.stackBillPaymentEvidence;
    // Forecast's one paid rule (stackBillPaidEvidence): a posted payment of exactly the plan, or one Grok Bot verified
    // with a "bill verified" note (counted at its own amount). The same rows stackSummary.bills.paid sums.
    var exact = r.stackBillPaid === true;
    // OD-089. A fully sorted purchase counts once at first evidence.
    var pending = evidence === 'pending-tied'
      || (evidence === 'pending' && (r.paymentPending === true || r.status === 'pending' || r.settlement === 'pending'));
    return pending ? 'pending' : exact ? 'paid' : r.stackBillPaid === false ? 'none' : null;
  }

  // CORE1-r4 R12 (L4): the row's date line. Display only.
  function representedPostedOn(r) {
    var list = get(buildCtx, ['data', 'liveOverlay', 'currentPeriodActuals', 'representedActuals']);
    if (!Array.isArray(list) || !r || r.id == null || typeof r.date !== 'string') return null;
    var hits = list.filter(function (a) { return a && a.id === r.id && a.date === r.date && a.pending !== true; });
    // A saved bill takes today's date of its payment only from a payment of the amount it was saved with.
    return hits.length === 1 && !(r.savedClose && hits[0].actual !== r.actual) && typeof hits[0].postedOn === 'string' && day(hits[0].postedOn) ? hits[0].postedOn : null;
  }
  function billWhen(r, mark) {
    if (mark === 'paid') { var on = representedPostedOn(r); return on ? 'Paid ' + day(on) : ''; }
    var due = !r.savedClose && typeof r.scheduledDue === 'string' && day(r.scheduledDue) ? r.scheduledDue : r.date;
    return day(due) ? 'Due ' + day(due) : '';
  }
  function stateRow(label, r, target, view) {
    var amountText = money(r.stackBillAmount);
    var evidence = r.stackBillPaymentEvidence;
    var partial = root.StackSheet?.partialBillAmounts?.(r, view);
    var mark = billPaymentMark(r);
    var pending = mark === 'pending', exact = mark === 'paid';
    // A pending or unmatched payment counts the plan; a differing posted payment may count above it (the Bills total
    // rule), so it is named from what it is, never "Planned".
    var name = amountText == null ? null : pending && exact ? 'Bill ' + amountText + ', pending' : exact ? 'Paid ' + amountText
      : evidence === 'posted-differs' ? amountText + ', payment not confirmed' : 'Planned ' + amountText;
    // A row's estimate is marked in its tap-in sheet, so the card prints it plain (owner decision, Dale, 2026-11-22), but
    // only when that sheet actually shows this same amount with its estimate marking (StackSheet.billHeadline, the
    // sheet's own rule). A row with no sheet, a sheet whose headline is a dash (no or a mismatched history entry, an
    // unpublished amount) or a different amount keeps the soft look here: its only place (lead rulings on pre-review
    // 7075040773 and Atlas 7075134982: every figure stays tagged).
    var soft = amountText != null && isEst(r.stackBillAmountTrust) && !sheetMarks(r, target);
    var when = partial ? '' : billWhen(r, mark);
    return '<li class="sc-row sc-bill' + (target ? ' sc-go-row' : '') + '"' + sheetAttrs(target) + '>' +
      (partial ? '<span><span class="sc-n">' + esc(label) + '</span><small class="sc-when">Paid ' +
        esc(partial.paid) + ' · Left ' + esc(partial.left) + '</small></span>'
        : when ? '<span><span class="sc-n">' + esc(label) + '</span><small class="sc-when" data-bill-when>' + esc(when) + '</small></span>'
        : '<span class="sc-n">' + esc(label) + '</span>') +
      '<span class="sc-a' + estCls(soft) + '"' + (name ? ' aria-label="' + esc(name) + '"' : '') + '>' + (amountText == null ? DASH : esc(amountText)) + '</span>' +
      '<span class="sc-ck">' + (pending ? '<span class="sc-pend" role="img" aria-label="pending">\u2026</span>'
        : exact ? '<span class="sc-check" role="img" aria-label="Paid">\u2713</span>' : '') + '</span>' + (target ? RCV : '') + '</li>';
  }

  // A saved close's bills, drawn as a running period's. The saved row says whether it was paid (Forecast's paidState, from the
  // saved payment itself): a bill settled by its schedule alone was seen by nobody and has no check.
  function savedBill(r) {
    var known = isNum(r.movement) && ['calculated', 'estimated'].includes(r.displayAmountTrust), paid = r.paidState === 'paid';
    return Object.assign({}, r, { savedClose: true, stackBillAmount: known ? Math.abs(r.movement) : null,
      stackBillAmountTrust: r.displayAmountTrust, stackBillPaid: paid, stackBillPaymentEvidence: paid ? 'posted-equal' : 'none' });
  }
  function savedBillRows(view, listed) {
    return (Array.isArray(view.bills) ? view.bills : []).filter(function (r) {
      return r && (!listed || listed.includes(r.id + '@' + r.date));
    }).map(function (r) {
      return stateRow(billName(billLabel(r)) || 'Bill', savedBill(r), billTarget('bill', r), view);
    }).join('');
  }
  // A saved close keeps no name of a bill the ledger's own recurring item named (scripts/private-period-history.js): the plan of today does.
  function billLabel(r) {
    var sb = root.StackBlocks;
    return r.label || (sb && typeof sb.billLabel === 'function' ? sb.billLabel(buildCtx?.recommendation, r) : '');
  }

  // Bills only appear in the pay period that owns the occurrence. A yearly bill that is not on the Savings list (Forecast.upcomingAnnualBills) is
  // named below them until its own pay period, as a plain row: label, date, amount. It is in no total, and a finished period does not name it.
  function annualRows(view) {
    var list = get(buildCtx, ['recommendation', 'upcomingAnnualBills', 'items']);
    if (!Array.isArray(list) || view.role === 'lookback' || view.timelineRole === 'past') return '';
    var rows = list.filter(function (r) { return r && r.id != null && !(r.date && r.date >= view.start && r.date <= view.end); }).map(function (r) {
      var on = LONG_DAY && day(r.date) ? LONG_DAY.format(new Date(r.date + 'T12:00:00Z')) : 'Date unavailable', a = money(r.amount);
      return '<li class="sc-row sc-annual" data-stack-annual-bill="' + esc(r.id) + '"><span><span class="sc-n">' + esc(billName(r.label) || 'Bill') +
        '</span><small class="sc-when">' + esc(on) + '</small></span><span class="sc-a">' + (a == null ? DASH : esc(a)) + '</span></li>';
    }).join('');
    return rows && '<li class="sc-row sc-when">Upcoming annual bills</li>' + rows;
  }
  function billsCard(view) {
    var split = get(view, ['stackSummary', 'bills']) || {};
    // A captured close may preserve the bill rows without the later split.
    // Reuse the original list. Never infer a current paid or owed figure.
    if (view.capturedClose) {
      var archived = split.atClose;
      // The same bills the head counts. Where today's plan cannot sort the saved rows, all of them.
      var saved = savedBillRows(view, archived?.listed);
      var recordedPaid = pairMoney(archived?.paid, archived?.total), recordedTotal = pairMoney(archived?.total, archived?.paid);
      if (recordedPaid != null && recordedTotal == null) recordedTotal = '—';
      var state = view.capturedClose.closingState;
      // CORE1-r4 R30 (M1): "At close" only; no "Provisional" or "Status unknown".
      var subtitle = state === 'complete-at-capture' ? 'At close' : '';
      return strip('bills', 'Bills', subtitle, recordedPaid, recordedTotal, 0,
        '<ul class="sc-list" data-bills-at-close>' + (saved || (archived?.listed ? '' : '<li class="sc-row">Details unavailable</li>')) + '</ul>',
        null, null, isEst(archived?.trust), true, null, true, null, { part: archived?.paid, whole: archived?.total, did: 'paid' });
    }
    var rows = split.minimumGapDisplay ? split.minimumGapDisplay.rows : stackBillRows(view);
    // Dale (2026-11-20): "bills needs the paid/owed". The head is Forecast's paid (stackSummary.bills.paid, the
    // checked Bills rows) over the Bills total, as Budget prints spent / budget, and the bar is the shell's one
    // shared drawing ratio of the two, as Budget's. An unpublished paid is a dash and an empty bar, never $0.
    var display = split.minimumGapDisplay && split.minimumGapDisplay.other;
    var paidFigure = split.paid === 0 && split.paidTrust === 'unavailable' ? null : split.paid, totalFigure = display ? display.amount : split.other;
    var paid = pairMoney(paidFigure, totalFigure), total = pairMoney(totalFigure, paidFigure);
    var annual = annualRows(view);
    var body = '<ul class="sc-list">' + rows.map(function (r) {
      return stateRow(billName(r.label || r.name) || 'Bill', r, billTarget('bill', r), view);
    }).join('') + annual + '</ul>';
    // No greyed bill amounts on the rows (owner decision, Dale, 2026-11-22): an estimated bill amount keeps its published
    // trust and is drawn soft in its tap-in sheet (stack-sheet.js). The head (paid / total) and its bar have no sheet, so
    // they stay soft when estimated: the only place that total's trust can show (lead ruling, ATLAS LEAD 12, on
    // pre-review 7074755817; every figure stays tagged).
    var countedPending = rows.some(function (r) { return r.stackBillPaid === true && billPaymentMark(r) === 'pending'; });
    return strip('bills', 'Bills', /* CORE1-r4 R30 (M1): no "Includes pending" */ '', paid, total, paid == null ? 0 : fill(split.paid, split.other), rows.length || annual ? body : '', ' / ', null,
      isEst(split.paidTrust, display ? display.trust : split.trust), true, null, false, null, { part: paidFigure, whole: totalFigure, did: 'paid' });
  }

  function budgetCard(view) {
    var hh = (view.capturedClose ? get(view, ['stackSummary', 'closedBudget']) : get(view, ['budgetProgress', 'household'])) || {};
    var spent = get(hh, ['actual', 'amount']), planned = get(hh, ['planned', 'amount']);
    var noHistory = (view.lookback || view.timelineRole === 'past') && !view.capturedClose
      && hh.actual?.trust === 'unavailable' && !isNum(planned);
    if (noHistory && spent === 0) spent = null;
    // CORE1-r4 R14 (B2b): the unsorted posted debits Forecast shows in Other spending are part of what is spent.
    var unsorted = view.capturedClose ? null : get(view, ['stackSummary', 'budgetUnsorted', 'amount']);
    if (isNum(spent) && isNum(unsorted)) spent = Math.round((spent + unsorted) * 100) / 100;
    var list = view.stackSummary?.budgetRows || view.householdBudget;
    var cats = (Array.isArray(list) ? list : []).filter(function (c) {
      return c && !c.informational && c.label;
    });
    // Forecast withholds the original plan (household.planned.amount null) for a completed period
    // without a dated snapshot: then no category denominator and no progress geometry is shown.
    var planPublished = isNum(planned) || (view.role !== 'lookback' && view.timelineRole !== 'past' && cats.some(function (c) {
      return c.withheldReason === 'ledger-budget-unavailable';
    }));
    var hhEst = isEst(get(hh, ['actual', 'trust']), get(hh, ['planned', 'trust']));
    var surplusBasis = get(view, ['stackSummary', 'surplus', 'basis']);
    var showReserve = surplusBasis !== 'last-recorded-snapshot' && surplusBasis !== 'posted-payday-transfer';
    // The reserve is the waterfall Budget line's own figure, read from the same published
    // source (OD-095): the folded surplus term when Forecast published it, the folded
    // reserve Forecast carries on a withheld surplus when it published that, else the
    // hold itself. One figure, one home, on both surfaces.
    var termReserve = get(view, ['stackSummary', 'surplus', 'terms', 'household']);
    var withheldReserve = get(view, ['stackSummary', 'surplus', 'budgetReserve']);
    var reserveSource = isNum(termReserve) ? 'stackSummary.surplus.terms.household'
      : isNum(withheldReserve) ? 'stackSummary.surplus.budgetReserve' : 'budgetHold';
    var reserveFigure = reserveSource === 'budgetHold' ? view.budgetHold
      : reserveSource === 'stackSummary.surplus.budgetReserve' ? withheldReserve : termReserve;
    // Match the Income stack's display-only estimate. Never use it
    // for a prior close, spending permission or a progress denominator.
    var estimatedReserve = showReserve && view.role === 'active' && !view.capturedClose
      && !isNum(reserveFigure) && view.budgetHoldStatus === 'to-confirm'
      && isNum(planned) && hh.planned?.completeness === 'complete'
      && isNum(view.stackSummary?.budgetEstimate?.amount);
    if (estimatedReserve) {
      reserveSource = 'stackSummary.budgetEstimate.amount';
      reserveFigure = view.stackSummary.budgetEstimate.amount;
    }
    var reserve = isNum(reserveFigure) && !(noHistory && reserveFigure === 0 && reserveSource === 'budgetHold')
      ? money(reserveFigure) : null;
    var reserveRow = !showReserve ? '' : '<li class="sc-row" data-row="budget-reserve"><span class="sc-n">' + 'Budget' + '</span>' +
      '<span class="sc-a" data-source="' + reserveSource + '">' +
      (reserve == null ? DASH : esc(reserve)) + '</span></li>';
    var extra = view.stackSummary?.categoryOverage;
    var adjusted = showReserve && !estimatedReserve && isNum(extra) && extra > 0 && reserve != null && isNum(planned);
    function explanation(label, amount) {
      return '<li class="sc-row sc-own"><span class="sc-n">' + label + '</span><span class="sc-a">' +
        esc(root.StackBlocks.money(amount, { cents: true })) + '</span></li>';
    }
    var breakdown = adjusted ? explanation('Original plan', planned) + explanation('Over category limits', extra) : '';
    // CORE1-r4 R14 (B2a, owner ruling): the block shows only its heading and the category rows; the Budget deduction is the
    // Income list's Budget line.
    // A row's two amounts turn to what is left or over at a tap, as the head's do (owner, Dale, 2026-12-30). Only where both print a
    // figure; anywhere else on the row, and on a row with a dash, a tap opens its purchases as before.
    function turns(key, html, c, known) {
      return key && known && isNum(c.planned) && root.StackBlocks.headAmounts
        ? root.StackBlocks.headAmounts(key, html, { name: c.label, part: isNum(c.spent) ? c.spent : 0, whole: c.planned, did: 'spent', over: true }) : html;
    }
    var body = '<ul class="sc-list">' + cats.map(function (c) {
      var target = c.withheldReason !== 'ledger-budget-unavailable' && (planPublished || view.capturedClose?.source === 'period-history') ? c.planned : null;
      var s = pairMoney(noHistory && c.spent === 0 && !c.recon?.length && !c.pendingRecon?.length ? null : c.spent, target);
      // Upcoming rows have no actuals yet. Print zero in the open projected
      // Spending slot only, not for withheld or saved evidence; Forecast's
      // published null and every total remain untouched.
      if (s == null && view.role === 'future' && view.timelineRole === 'next' && !view.capturedClose
          && c.projected === true && c.spent === null && isNum(target)
          && !c.withheldReason && !c.targetMissing && !c.pendingAllocation) s = pairMoney(0, target);
      if (s == null && c.pendingAllocation) s = DASH; // CORE1-r4 R30 (M1): a dash where "Payment pending" stood
      var rowLive = !view.capturedClose && !view.lookback && (view.timelineRole == null || view.timelineRole === 'current');
      var dashNA = false;
      if (s == null && view.role === 'active' && (c.withheldReason === 'card-purchase-coverage' || rowLive)) {
        s = DASH;
        dashNA = rowLive;
      }
      var p = planPublished ? pairMoney(c.planned, c.spent) : null;
      // A captured category can have its own target even if the period-wide plan is withheld.
      var capturedTarget = view.capturedClose?.source === 'period-history' ? pairMoney(c.planned, c.spent) : null;
      var targetText = c.withheldReason === 'ledger-budget-unavailable' ? '—' : p ?? capturedTarget;
      var est = budgetEst(c);
      var tgt = c.id != null ? 'budget:' + c.id : null;
      // The mini bar is always drawn under the name; with no published plan it is an empty track, never a guessed fill.
      return '<li class="sc-row' + (tgt ? ' sc-go-row' : '') + '"' + sheetAttrs(tgt) + '><span><b class="sc-n">' + esc(c.label) + '</b>' +
        '<span class="sc-mini' + estCls(est.spent || est.planned) + '"><i style="width:' + (p == null ? 0 : fill(c.spent, c.planned)) + '%"></i></span></span>' +
        (s == null && targetText == null ? '' : turns(tgt, '<span class="sc-a">' + (s == null ? '' : dashNA ? DASH_NA : '<span' + estAttr(est.spent) + '>' + esc(s) + '</span>')
          + (targetText == null ? '' : '<i' + estAttr(est.planned) + '> / ' + esc(targetText) + '</i>') + '</span>', c, s != null && s !== DASH && (p ?? capturedTarget) != null)) + (tgt ? RCV : '') + '</li>';
    }).join('') + '</ul>';
    var head = money(spent);
    // Forecast's own difference (budgetProgress.household.delta) leaves out the unsorted debits this head counts, so it is not the head's.
    function tap(part, whole, partial) { return { part: part, whole: whole, partial: partial, did: 'spent', over: true }; }
    var subtotal = get(hh, ['actual', 'subtotal', 'amount']);
    if (!isNum(subtotal)) subtotal = get(hh, ['knownSubtotal', 'amount']);
    if (isNum(subtotal) && isNum(unsorted)) subtotal = Math.round((subtotal + unsorted) * 100) / 100; // CORE1-r4 R14 (B2b)
    if (!isNum(spent) && isNum(subtotal) && view.role === 'active' && !view.capturedClose)
      return strip('budget', 'Budget', 'Subtotal', pairMoney(subtotal, planned), pairMoney(planned, subtotal), 0, body, ' / ', null, true, true, 'known spending / budget', true, null, tap(subtotal, planned, true));
    // SEAM1-r2 D5 (Manual p.8): a category with no target from any source leaves the plan total unresolved, so the
    // head is a labelled Subtotal with a dash for the plan; the category rows keep their own figures.
    if (view.role === 'active' && !view.capturedClose && !isNum(planned) && cats.some(function (c) { return c.targetMissing === true; }))
      return strip('budget', 'Budget', 'Subtotal', head, DASH, 0, body, ' / ', null, hhEst, true, 'spent / budget subtotal', true, null, tap(spent, null));
    var planText = pairMoney(planned, spent);
    // No visible descriptor under the name (Dale, 2026-11-20); the words stay for a screen reader only.
    if (adjusted) return strip('budget', 'Budget', 'Spent / set aside', pairMoney(spent, reserveFigure), reserve == null ? reserve : pairMoney(reserveFigure, spent), fill(spent, reserveFigure), body, ' / ', null, hhEst, true, null, false, null, tap(spent, reserve == null ? null : reserveFigure));
    return strip('budget', 'Budget', '', pairMoney(spent, planned), planText, fill(spent, planned), cats.length ? body : '', ' / ', null, hhEst, true, 'spent / budget', false, null, tap(spent, planned));
  }

  // Savings (owner rule, Dale 2026-11-20): the savings balance poured into the goals, nearest due first. Forecast
  // pours; this card prints. Head "$saved / $needed" with a bar; open, one row per goal, "$saved / $needed" with its
  // own small bar, then what is left over as Unallocated (only when Forecast publishes it above $0). A withheld figure
  // is a dash, never $0 and never hidden: the goal names always show. Forecast publishes the card for the current
  // and every upcoming period (stackSummary.savings is null on a finished one, and then there is no card).
  // #2248 (Dale, 2026-12-07): the two published figures a Funded row prints under its badge, asked of the opened sheet (one
  // home): the sheet's Funded and the ledger's Spent, text and number each. Null for an item with no tagged spending.
  function itemFacts(detail) {
    var sheet = root.StackSheet;
    return detail && buildCtx && sheet && typeof sheet.savingsRowFacts === 'function' ? sheet.savingsRowFacts(buildCtx, detail) : null;
  }
  function savingsCard(view) {
    var dated = view.stackSummary?.savingsAtBalance;
    var sv = dated || view.stackSummary?.savingsOnDueDay || get(view, ['stackSummary', 'savings']);
    if (!sv || typeof sv !== 'object') return '';
    var items = Array.isArray(sv.items) ? sv.items.filter(function (i) { return i && i.label; }) : [];
    var details = new Map((sv.details || []).map(function (item) { return [item.key, item]; }));
    var rowDetails = new Map((sv.rowDetails || []).map(function (item) { return [item.key, item]; }));
    var paid = [...details.values()].filter(function (item) { return item.ownerPaid || item.linkedPaid; });
    var t = sv.totals || {};
    var saved = pairMoney(t.saved, t.needed), needed = pairMoney(t.needed, t.saved);
    var known = saved != null && needed != null;
    // SAVF: the head is gross funded money (incl. the spent portion) over the sum of
    // goal targets, as published (totals.fundedGross / totals.goal). A null gross
    // prints a dash while a known goal stays shown; pool-left (totals.balance) is a
    // separate detail below, never the head numerator.
    var fundedGross = pairMoney(t.fundedGross, t.goal), goalTotal = pairMoney(t.goal, t.fundedGross);
    var headGrossKnown = fundedGross != null || goalTotal != null;
    var headEst = (headGrossKnown ? fundedGross != null : known) && isEst(t.trust);
    var dueLine = function (detail) {
      var text = root.StackSheet?.dueText ? root.StackSheet.dueText(detail) : '';
      return text ? '<small class="sc-due">' + esc(text) + '</small>' : '';
    };
    var row = function (label, f, n, trust, width, target, isPaid, plainText, sep, due) {
      var est = estCls(isEst(trust));
      var right = plainText ? '<span class="sc-a' + est + '">' + esc(plainText) + '</span>' : f == null ? '<span class="sc-a">' + DASH + '</span>'
        : '<span class="sc-a' + est + '">' + esc(f) + (n == null ? '' : '<i>' + (sep || ' / ') + esc(n) + '</i>') + '</span>';
      var open = target ? ' sc-go-row' : '';
      var control = sheetAttrs(target) + '><span><b class="sc-n">' + esc(label) + '</b>' + (due || '') + '</span>' + right + (target ? RCV : '');
      return '<li class="sc-row' + open + (isPaid ? ' sc-paid' : '') + '"' + control + '</li>';
    };
    var fundedRow = function (label, trust, under, target, word, due) {
      var est = estCls(isEst(trust));
      var right = '<span class="sc-a sc-fd' + est + '"><b class="sc-badge"><span aria-hidden="true">\u2713</span> ' + (word || 'Funded') + '</b>' +
        (under == null ? '' : '<small class="sc-fd-under">' + esc(under) + '</small>') + '</span>';
      return '<li class="sc-row' + (target ? ' sc-go-row' : '') + '"' + sheetAttrs(target) + '><span><b class="sc-n">' + esc(label) +
        '</b>' + (due || '') + '</span>' + right + (target ? RCV : '') + '</li>';
    };
    function completedCaption(detail) {
      var facts = itemFacts(detail);
      var funded = detail.completed.funded, plan = detail.completed.plannedCost;
      // With no published Funded, a finished goal prints its plan, as its sheet does; a dash only when neither is known.
      var byPlan = !isNum(funded) && isNum(plan);
      var fundedText = isNum(funded) || byPlan ? root.StackBlocks.money(byPlan ? plan : funded, { cents: true }) : DASH;
      if (facts?.retainedLine) return facts.retainedLine + ' \u00b7 ' + (byPlan ? 'Goal ' : 'Funded ') + fundedText;
      if (facts?.spentText != null || isNum(funded)) {
        return (facts?.spentText ?? DASH) + ' spent of ' + fundedText;
      }
      return null;
    }
    var closedGoals = [];
    var paidRows = paid.map(function (i) {
      if (i.ownerPaid && i.completed) {
        closedGoals.push(fundedRow(i.label, i.completed.trust, completedCaption(i), 'savings:' + i.key, 'Completed'));
        return '';
      }
      var amount = money(i.commitmentCost.paid?.amount);
      return row(i.label, amount == null ? 'Paid' : 'Paid ' + amount, null, null, null, 'savings:' + i.key, true);
    }).join('');
    if (!items.length && !paidRows && !closedGoals.length) {
      if (!t.balanceHeadTrust) return ''; // no goals in this period's pour
      var remainder = row('Unallocated', money(t.unallocated), null, t.trust, null);
      return strip('savings', 'Savings', 'Balance', money(t.balance), null, 0, '<ul class="sc-list">' + remainder + '</ul>',
        null, null, isEst(t.balanceHeadTrust), true);
    }
    var currentDetails = view.timelineRole === 'next' || view.timelineRole === 'future'
      ? buildCtx?.recommendation?.payPeriodViews?.find(function (p) { return p && p.timelineRole === 'current' && !p.capturedClose; })?.stackSummary?.savings?.details
      : null;
    var finishedGoals = [];
    if (view.timelineRole === 'next' && view.stackSummary?.savingsOnDueDay) {
      currentDetails = buildCtx?.recommendation?.payPeriodViews?.find(function (p) { return p && p.timelineRole === 'current' && !p.capturedClose; })?.stackSummary?.savingsOnDueDay?.details || currentDetails;
    }
    var openRows = items.map(function (i) {
      // #1808 (Dale, #821 7263574345): the row is always funded / needed with its bar on funding, tagged purchases
      // or not. Spent and what remains are in the opened item.
      var sheetDetail = details.get(i.id), target = sheetDetail ? 'savings:' + i.id : null;
      var detail = sheetDetail || rowDetails.get(i.id), due = dueLine(detail || i);
      // One format on every item (lead brief, Savings blitz S2, 2026-12-09): '$funded of $goal'. Funded is the opened sheet's Funded
      // (the item's own funding when tagged spending is linked, else the pour's share); the goal is Forecast's published planned
      // cost (fundingBasis, #2249), or, with nothing tagged, the goal the row itself carries. Both are read as published, never computed. A figure
      // that is not published is a dash, with no badge, label or descriptor (#2005); Spent and what remains are in the opened item.
      var facts = detail && detail.itemFunding ? itemFacts(detail) : null;
      var funded = detail && detail.itemFunding ? (facts ? facts.fundingText : null) : pairMoney(i.saved, detail && detail.goalDisplay ? detail.goalDisplay.plannedCost : i.needed);
      var goalAmount = detail && detail.itemFunding && !(dated && detail.goalDisplay) ? null
        : detail && detail.goalDisplay ? detail.goalDisplay.plannedCost : i.needed;
      var goal = facts && facts.plannedText != null ? facts.plannedText : pairMoney(goalAmount, facts ? facts.spent ?? facts.funding : i.saved);
      if (detail && detail.completed) {
        finishedGoals.push(fundedRow(i.label, detail.completed.trust, completedCaption(detail), target, 'Completed'));
        return '';
      }
      // Upcoming rowDetails do not repeat the Current sheet's completed fact.
      // Both rosters must name the same occurrence(s) and the same tally before
      // reusing that published fact for placement; the upcoming row still has
      // no sheet of its own and no new funding or spending figure.
      if (!sheetDetail && currentDetails && detail?.members?.length) {
        var matches = currentDetails.filter(function (candidate) { return candidate.key === i.id; });
        var done = matches.length === 1 ? matches[0] : null;
        var earlierSpend = done?.commitmentCost?.taggedSpend, laterSpend = detail.commitmentCost?.taggedSpend;
        if (done?.completed && done.members?.length === detail.members.length
            && done.members.every(function (key, index) { return key === detail.members[index]; })
            && earlierSpend?.status === laterSpend?.status && earlierSpend?.amount === laterSpend?.amount
            && earlierSpend?.retainedAsOf === laterSpend?.retainedAsOf) {
          finishedGoals.push(fundedRow(i.label, done.completed.trust, completedCaption(done), null, 'Completed'));
          return '';
        }
      }
      // Both views use the same observation. Only repeat a qualified spending state when their rosters and figures match.
      var spentState = facts?.spentGoalLabel;
      if (!spentState && facts && goal != null && currentDetails && detail?.members?.length) {
        var current = currentDetails.find(function (candidate) { return candidate.key === i.id; });
        var sameMembers = current?.members?.length === detail.members.length
          && current.members.every(function (key, index) { return key === detail.members[index]; });
        if (sameMembers) {
          var currentFacts = itemFacts(current);
          if (currentFacts && currentFacts.spent === facts.spent && currentFacts.plannedText === (facts.plannedText ?? money(goalAmount))) spentState = currentFacts.spentGoalLabel;
        }
      }
      if (spentState && goal != null) {
        var caption = facts.spentText + ' spent of ' + goal;
        var spentLine = '<span class="sc-a sc-fd"><b>' + esc(spentState) + '</b><small class="sc-fd-under">'
          + esc(caption) + '</small></span>';
        return '<li class="sc-row' + (target ? ' sc-go-row' : '') + '"' + sheetAttrs(target)
          + '><span><b class="sc-n">' + esc(i.label) + '</b>' + due + '</span>' + spentLine + (target ? RCV : '') + '</li>';
      }
      if (funded == null) {
        // The sheet may publish Spent and a same-roster Goal even when Funded is withheld, and it does for a goal wholly spent earlier.
        var sheetGoal = facts?.plannedText ?? pairMoney(sheetDetail?.goalDisplay?.plannedCost, facts?.spent) ?? facts?.spentOutText;
        var spentOfGoal = sheetDetail && !facts?.mixedRoster && facts?.spentText != null && sheetGoal != null
          ? facts.spentText + ' spent of ' + sheetGoal : null;
        return row(i.label, null, null, null, null, target, false,
          goal != null && i.saved === null && i.needed != null ? 'Goal ' + goal : spentOfGoal, null, due);
      }
      // Fully funded on Forecast's published claim (fundingBasis.funded, read as published, never recomputed here): the dark Funded
      // badge with Spent of Goal beneath. No published Spent: no amount line at all, no zero and no new word. Never sticky: the next reading's flag decides (Dot, #2307 7565006251).
      if ((!dated || detail?.fundedEitherOrder === true) && facts && facts.basisFunded === true && goal != null) {
        var under = facts.spentText != null ? facts.spentText + ' spent of ' + goal
          : facts.retainedLine ? funded + ' funded \u00b7 ' + facts.retainedLine : null;
        // #2409: the open Goal and the whole-group Spent are different rosters: never print them as one pair (Dot, #2307 7594598005).
        if (facts.mixedRoster && facts.spentText != null) under = null;
        return fundedRow(i.label, i.trust, under, target, null, due);
      }
      // The last reported balance can cover the claim even if today's
      // funding is unresolved. Date the badge and omit the current tick.
      if (dated && facts?.basisFunded === true && !facts.mixedRoster && facts.spentText != null && goal != null) {
        var at = dated.balanceDates.length === 1 ? 'Funded · ' + day(dated.balanceDates[0]) : 'Funded at last balance';
        return '<li class="sc-row' + (target ? ' sc-go-row' : '') + '"' + sheetAttrs(target)
          + '><span><b class="sc-n">' + esc(i.label) + '</b>' + due + '</span>'
          + '<span class="sc-a sc-fd"><b class="sc-badge" data-saved-funding>' + esc(at) + '</b><small class="sc-fd-under">'
          + esc(facts.spentText + ' spent of ' + goal) + '</small></span>' + (target ? RCV : '') + '</li>';
      }
      // Current sheet pair only. Pending spend can reach the Goal without qualifying for a badge.
      if (sheetDetail && sheetDetail.showSpentOfGoal === true && facts && !facts.mixedRoster && facts.spentText != null && goal != null) {
        if (facts.exceedsGoal) {
          return '<li class="sc-row' + (target ? ' sc-go-row' : '') + '"' + sheetAttrs(target)
            + '><span><b class="sc-n">' + esc(i.label) + '</b>' + due + '</span>'
            + '<span class="sc-a sc-fd"><b class="sc-badge">Over goal</b><small class="sc-fd-under">'
            + esc(facts.spentText + ' spent of ' + goal) + '</small></span>' + (target ? RCV : '') + '</li>';
        }
        return row(i.label, null, null, i.trust, null, target, false, facts.spentText + ' spent of ' + goal, null, due);
      }
      // A known funded figure with an unpublished goal keeps the grammar, with the goal slot dashed: never the remaining need.
      return row(i.label, funded, goal == null ? '\u2014' : goal, i.trust, null, target, false, null, ' of ', due);
    }).join('');
    var completedRows = finishedGoals.concat(closedGoals).join('');
    var completedGroup = completedRows ? '<li class="sc-row"><details class="sc-completed"><summary><b>COMPLETED</b></summary>' +
      '<ul class="sc-list">' + completedRows + '</ul></details></li>' : '';
    var body = '<ul class="sc-list">' + openRows + paidRows + completedGroup + (!dated && isNum(t.unallocated) && t.unallocated > 0 && known ? row('Unallocated', money(t.unallocated), null, t.trust, null) : '') + '</ul>';
    // SAVF detail line (opened card only; suppressed on the Balance-head branch above
    // whose head already is the balance): pool-left, total spent and still to fund as
    // published. A published null is a dash; an absent field (an older publication)
    // omits its part. Proved $0 stays $0.
    var detailParts = [];
    if (t.balance !== undefined) detailParts.push('Balance ' + (isNum(t.balance) ? money(t.balance) : DASH));
    if (t.spent !== undefined) detailParts.push('Spent ' + (isNum(t.spent) ? money(t.spent) : DASH));
    if (t.stillToFund !== undefined) detailParts.push('Still to fund ' + (isNum(t.stillToFund) ? money(t.stillToFund) : DASH));
    // CORE1-r4 R12 (S4, owner decision): the summary line is no longer printed; its figures stay published, unread here.
    var detailLine = detailParts.length ? '' : '';
    if (t.balanceHeadTrust) // no row is still in the pour (#1802: tally-only rows may remain listed)
      return strip('savings', 'Savings', 'Balance', money(t.balance), null, 0, body, null, null, isEst(t.balanceHeadTrust), true);
    var balanceLabel = dated ? (dated.balanceDates.length === 1
      ? 'Balance · ' + new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(dated.balanceDates[0] + 'T12:00:00Z'))
      : 'Reported balances') : '';
    // CORE1-r4 R10b (S3, owner decision): the big number is the actual dated Savings balance (the Balance figure below), over the
    // goals still to be covered: Forecast's published totals.needed (each goal of the roster less what its spending has met; a dash
    // when withheld). The bar is that ratio, capped at 100% (full when nothing is left to cover). Rows, badges, Over goal, Spent and Still to fund are unchanged.
    // What is still to go is Forecast's own totals.stillToFund (the goals' cost less what each has, as the rows below print it), and
    // a dash where it has none: part of the balance can belong to purchases already made, and then the two amounts alone say too little.
    if (headGrossKnown) return strip('savings', 'Savings', balanceLabel, pairMoney(t.balance, t.needed), needed != null ? pairMoney(t.needed, t.balance) : DASH,
      isNum(t.balance) && isNum(t.needed) ? (t.needed > 0 ? fill(t.balance, t.needed) : 100) : 0, detailLine + body, ' / ', null,
      isEst(t.trust), true, null, false, null, { part: t.balance, whole: t.needed, still: isNum(t.stillToFund) ? t.stillToFund : null, did: 'saved', word: 'to go' });
    if (headGrossKnown) return strip('savings', 'Savings', balanceLabel, fundedGross, goalTotal,
      fundedGross != null && goalTotal != null ? fill(t.fundedGross, t.goal) : 0, detailLine + body, ' / ', null, headEst, true);
    if (!known && isNum(t.balance)) return strip('savings', 'Savings', balanceLabel || 'Balance', money(t.balance), null, 0, detailLine + body, null, null, headEst, true);
    return strip('savings', 'Savings', balanceLabel, known ? saved : null, known ? needed : null,
      known ? fill(t.saved, t.needed) : 0, detailLine + body, ' / ', null, headEst, true, null, false, null,
      { part: known ? t.saved : null, whole: known ? t.needed : null, still: isNum(t.stillToFund) ? t.stillToFund : null, did: 'saved', word: 'to go' });
  }

  // Bills account (Dale's decision recorded on #821; lead brief #1620 7181064255): the Bills bank account, read from
  // Forecast's stackSummary.billsAccount (the active pay period only; no card elsewhere). Closed: the bank reading now
  // and its date, no projection and no bar; a missing, misaligned or stale reading is a dash. Open: only the Bills
  // account's own ledger transactions for the current pay period, newest first, each with its displayed Lunch Money
  // payee, date and amount (money in reads as in, pending rows read as pending). Everything is Forecast's, printed as
  // given. An unreadable list shows a dash, never a sentence.
  var DAY = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : null;
  var LONG_DAY = DAY && new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
  function day(iso) {
    return DAY && typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? DAY.format(new Date(iso + 'T12:00:00Z')) : '';
  }
  function txMoney(v, signed) {
    return isNum(v) ? root.StackBlocks.money(v, { cents: true, signed: !!signed }) : null;
  }
  function accountRow(item) {
    var incoming = item.direction === 'in';
    var pending = item.pending === true;
    var a = txMoney(item.amount, incoming);
    var d = day(item.date);
    var when = d ? (pending ? d + ' \u00b7 Pending' : d) : (pending ? 'Pending' : '');
    var printed = item.label || 'Transaction';
    // The one naming rule of a purchase line (public/display-name.js), as in Budget. Money in is no purchase.
    // Forecast's own words (`unnamed`) in plain ones; the card is the one Credit counts the payment to (`cardId`).
    var card = item.cardId && (get(estView, ['stackSummary', 'credit', 'lines']) || []).filter(function (line) { return line && line.id === item.cardId; })[0];
    var to = !card ? '' : typeof root.StackBlocks.cardName === 'function' ? root.StackBlocks.cardName(buildCtx.data, card.id, card.label) : card.label, own = item.unnamed === true || !item.label;
    var label = root.DisplayName && own && !root.DisplayName.itemName(item) ? root.DisplayName.wordsHtml(printed, esc, { incoming: incoming, paidTo: to }) : null;
    if (label === null) label = !incoming && root.DisplayName ? root.DisplayName.purchaseHtml({ displayedPayee: printed, displayedNote: item.displayedNote, amount: item.amount }, '', esc) : esc(printed);
    return '<li class="sc-row sc-acct' + (pending ? ' sc-pending' : '') + '"><span><b class="sc-n">' +
      label + '</b>' + (when ? '<span class="sc-d">' + esc(when) + '</span>' : '') + '</span>' +
      '<span class="sc-a' + (incoming ? ' sc-in' : '') + '"' + (incoming && a != null ? ' aria-label="Money in ' + esc(a) + '"' : '') + '>' +
      (a == null ? DASH : esc(a)) + '</span></li>';
  }
  function billsAccountCard(view, marker) {
    var ba = get(view, ['stackSummary', 'billsAccount']);
    if (!ba || typeof ba !== 'object' || !ba.now) return '';
    var amount = ba.now.amount;
    var now = money(amount);
    var sub = now == null ? '' : 'Bank reading ' + day(ba.now.asOf);
    var body;
    if (ba.status !== 'ready' || !Array.isArray(ba.transactions)) {
      body = '<p class="sc-unavailable">' + DASH + '</p>';
    } else {
      var rows = ba.transactions.filter(function (r) { return r && typeof r === 'object'; }).map(accountRow).join('');
      body = rows ? '<ul class="sc-list">' + rows + '</ul>' : '';
    }
    // "now" says the reading is current: a bank sync dated today or the previous household day (OD-068). A dated or
    // retained view (liveOverlay.retainedRefresh, the same signal that turns the current-period chip from "Now" to
    // "As of", plan.js budgetSurfaceHtml) drops the word, and the bank-reading date beside the figure stands alone (#1712).
    var dated = !!get(buildCtx, ['data', 'liveOverlay', 'retainedRefresh']) || !!(ba.now && ba.now.dateStale === true);
    return strip('billsacct', 'Bills account', sub, now, now == null || dated ? null : '', 0, body, ' now', null, false, true, null, true, marker);
  }

  function buildCards(ctx) {
    var view = selectView(ctx);
    if (!view) return { html: '', markerPlaced: false };
    estView = view;
    buildCtx = ctx;
    try {
      // The shell owns the verdict; the card owns only its placement.
      var marker = view.timelineRole === 'current' ? ctx.paydayMarker : null;
      var markerHtml = marker ? '<span class="sc-payday-check" role="status" data-shortfall-'
        + (marker.kind === 'reported' ? 'reported' : 'unavailable') + '>' + esc(marker.text) + '</span>' : '';
      var billsAccount = billsAccountCard(view, markerHtml);
      return { html: '<div class="sc-cards">' + billsCard(view) + budgetCard(view) + savingsCard(view) + billsAccount + '</div>',
        markerPlaced: !!(markerHtml && billsAccount) };
    } finally {
      estView = null;
      buildCtx = null;
    }
  }

  function buildCardsHTML(ctx) { return buildCards(ctx).html; }

  function render(container, ctx) {
    if (!container) return;
    var cards = buildCards(ctx);
    container.innerHTML = cards.html;
    // Enter or Space on a focused row acts as a click; a card's open state is mirrored onto its head. Listened for on the
    // pile (once), because the shell places each card in its own slot of the pile (reorderable stacks), outside this
    // container; only this block's cards are handled.
    var host = (container.closest && container.closest('[data-stack-pile]')) || container;
    if (!host.__stackCardsKeys && typeof host.addEventListener === 'function') {
      host.__stackCardsKeys = true;
      host.addEventListener('toggle', function (e) {
        var d = e.target, sum = d && d.querySelector && d.classList && d.classList.contains('sc-card') && d.querySelector(':scope > summary');
        if (sum && d.hasAttribute) sum.setAttribute('aria-expanded', d.hasAttribute('open') ? 'true' : 'false');
      }, true);
      host.addEventListener('keydown', function (e) {
        var t = e.target;
        if ((e.key === 'Enter' || e.key === ' ') && t && t.getAttribute && t.getAttribute('data-stack-sheet') && t.closest && t.closest('.sc-card')
          && typeof t.click === 'function') {
          e.preventDefault();
          t.click();
        }
      });
    }
    return cards.markerPlaced;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { render, buildCardsHTML, stackBillRows, billPaymentMark };
  } else if (root.StackBlocks && typeof root.StackBlocks.register === 'function') {
    root.StackBlocks.register('cards', render);
  }
})(typeof window !== 'undefined' ? window : globalThis);
