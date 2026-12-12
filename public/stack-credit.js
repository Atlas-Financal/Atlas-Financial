/* Stack Wallet block 'credit' (B4): the Credit card. Design: the Stack Wallet artifact (invented data).
 *
 * Reads the selected pay period's view.stackSummary.credit: Forecast's one card-target publication for the view (desk
 * ruling (E), #1573), Forecast.stackCreditLines on the view's own cardPeriodMovements and bills split, built with the period:
 *   -> { lines: [{ id, label, paid, spent, net, minimum, toGo (figures {amount|null, trust, reasons}), status,
 *                  minimumCovered: {value: true|false|'unknown'}, transactions }],
 *        totals: { paid, spent, trust, completeness: 'complete'|'partial'|'none', excluded: [ids], reasons } }
 *
 * Closed: "Credit" and total paid back / total target from totals.paidBack and totals.target (OD-052). Open: one row per line, the card's name and "Paid back / Total to pay back" (OD-033) only, with no descriptor, label, check or date
 * (owner, Dale, 2026-12-02); green when Forecast publishes targetCovered. HELOC: its minimum is its target. Each row opens the sheet
 * (data-stack-sheet="card:<id>"), which reads the same line through window.StackCredit.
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
  const paidMoney = r => progressMoney(r.x, hidesShortfall(r.x, r.target));

  const amountOf = figure => (figure && num(figure.amount) ? figure.amount : null);
  // The pending-row marker in the card sheet: a hollow dot with the accessible name "pending" (no printed word, rule B5).
  const PENDING_DOT = '<span class="stack-sheet-txp" role="img" aria-label="pending"></span>';
  // The pending-payment mark on the Credit row and sheet: an ellipsis in muted ink with the accessible name
  // "Payment pending" (no visible status word, rule B5; matches the Bills card's pending mark).
  const PENDING_MARK = '<span class="stack-credit-pend" role="img" aria-label="Payment pending">\u2026</span>';
  const CHEV = '<svg class="stack-chev" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M5 2.5 9.5 7 5 11.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // The one Forecast reading per render: memoised on the ctx object the shell passes to every block, so the sheet
  // reads the same lines this card prints.
  const readings = new WeakMap();
  function read(ctx) {
    if (!ctx || typeof ctx !== 'object') return null;
    if (readings.has(ctx)) return readings.get(ctx);
    let out = null;
    const views = ctx.recommendation && Array.isArray(ctx.recommendation.payPeriodViews) ? ctx.recommendation.payPeriodViews : [];
    const view = views.find(v => v && v.start === ctx.selectedPeriodKey);
    const d = ctx.data;
    // The view's one card-target publication (desk ruling (E), #1573): Forecast builds it with the period and publishes it
    // as stackSummary.credit; the page never recomputes it.
    const result = view && view.stackSummary ? view.stackSummary.credit : null;
    if (result && Array.isArray(result.lines) && result.totals && d) {
      // Each line's name: its Lunch Money account's (StackBlocks.cardName), else Forecast's label.
      const name = line => window.StackBlocks && typeof window.StackBlocks.cardName === 'function'
        ? window.StackBlocks.cardName(d, line.id, line.label) : line.label;
      out = { lines: result.lines.map(line => (line && typeof line === 'object' ? { ...line, label: name(line) } : line)), totals: result.totals, view };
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
  // A published target of $0 that is $0 only because new charges are unknown (Forecast's new-charges-unavailable reason) is no
  // known target: it prints the dash, never "$0" (Dale, 2026-12-01: never a false zero). Every other target prints as
  // published, plain, with no symbol or word. Only the published reason and amount are read.
  const isUnknownZero = target => !!target && target.amount === 0 && Array.isArray(target.reasons)
    && target.reasons.includes('new-charges-unavailable');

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
    const toward = amountOf(line.paidBack) === 0 && line.paidBack?.reasons?.includes('paid-unavailable-counted-as-zero')
      ? null : amountOf(line.paidBack);
    if (toward != null) out.x = toward;
    else if (line.cardActivityHold === true) {
      out.x = amountOf(line.confirmedPaymentSent);
      out.sentOnly = out.x != null;
    }
    out.paidPending = toward != null && Array.isArray(line.paidBack?.reasons) && line.paidBack.reasons.includes('includes-pending');
    const covered = line.targetCovered && line.targetCovered.value === true && COVERAGE_TRUST.includes(line.targetCovered.trust);
    if (out.x != null && !out.sentOnly && covered && line.status !== 'upcoming') out.tone = 'good';
    // Dale, 2026-12-08 (OD-028): a card's row asks "what was charged this period, and is it proved repaid", not "how far toward
    // the target". For a card (not the HELOC) X is Forecast's currentPurchaseRepayment and the divisor is the same period's
    // published spent. Either one unavailable is a dash, never a false zero; a held card keeps its own dash. The minimum,
    // the target and the carry stay in the sheet as their own rows and no longer count as progress here.
    if (line.id !== 'heloc' && line.state !== 'not-a-spend-card' && !out.sentOnly) {
      const repaid = amountOf(line.currentPurchaseRepayment);
      out.x = repaid;
      out.paidPending = false;
      out.xSoft = est(view, trustOf(line.currentPurchaseRepayment));
      out.target = spent != null && spent > 0 ? spent : null;
      out.targetOff = spent == null;
      out.targetSoft = est(view, trustOf(line.spent));
      out.repaidCurrent = true;
      out.tone = repaid != null && spent != null && spent > 0 && repaid >= spent && line.status !== 'upcoming'
        && COVERAGE_TRUST.includes(trustOf(line.currentPurchaseRepayment)) && COVERAGE_TRUST.includes(trustOf(line.spent)) ? 'good' : '';
    }
    return out;
  }
  // X is named for a screen reader: "Paid back $20" (or "Paid back $20, payment pending" when it includes a pending
  // payment). The visible figure stays the number (with the pending ellipsis when pending); role="img" makes the name
  // the announcement.
  const xName = r => (r.x == null ? '' : (r.sentOnly ? 'Confirmed payment sent ' : 'Paid back ')
    + paidMoney(r) + (r.paidPending ? ', payment pending' : ''));
  // A published payment keeps its "+" (Dale, 2026-11-20: "I just need the plus minus there"); OD-033 removed the minus,
  // since the left side is never a net. A bare "$0" for nothing. Chosen by comparing the published figure with zero.
  const signed = r => (r.x > 0 ? '+' + paidMoney(r) : paidMoney(r));
  const spentName = r => progressMoney(r.target, r.x == null || hidesShortfall(r.x, r.target));
  const figureHtml = (r, onRow) => {
    // Class tokens only, from this file's fixed vocabulary: the tone ('', 'good', 'bad') and the shell's trust treatment
    // (StackBlocks.estClass: now always ''), never a published string.
    const tone = r.tone ? ` is-${r.tone}` : '';
    const xSoft = r.x == null ? '' : r.xSoft;
    const targetSoft = r.targetSoft;
    return (r.paidPending ? PENDING_MARK : '')
      + `<span class="stack-credit-x${tone}${xSoft}"${r.x == null ? '' : ` role="img" aria-label="${esc(xName(r))}"`}>${r.x == null ? dash : esc(signed(r))}</span>`
      + (r.target != null ? `<i class="stack-credit-of${targetSoft}"${onRow && r.repaidCurrent ? ` role="img" aria-label="Spent ${esc(spentName(r))}"` : ''}> / ${esc(progressMoney(r.target, hidesShortfall(r.x, r.target)))}</i>` : r.targetOff ? `<i class="stack-credit-of"> / ${dash}</i>` : '');
  };
  const paidOfSpent = line => (amountOf(line.paid) != null && amountOf(line.spent) != null
    ? `${money(amountOf(line.paid))} of ${money(amountOf(line.spent))}` : '');
  // The card's last balance snapshot (#1447's line.balance, a stock, never a movement): printed only where the line's
  // paid and spent are not both published, with its own trust (soft when estimated). Nothing when unpublished, never $0.
  const balanceShown = line => line.id !== 'heloc' && !paidOfSpent(line) && amountOf(line.balance) != null;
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
  // tick or other status word; empty when none is due; a dash when the minimum is unknown. A held or missing spent figure is
  // not zero: that card keeps its pair (and its hold). Read only; nothing is added or compared here.
  const provedZeroSpent = line => line.cardActivityHold !== true && amountOf(line.spent) === 0
    && COVERAGE_TRUST.includes(trustOf(line.spent)) && Array.isArray(line.spent.reasons) && line.spent.reasons.length === 0;
  // A designated no-feed card is one whose spending Forecast does not publish; if it ever did, the card would be observed and print its pair.
  const unobservedNoFeed = line => line.noFeed === true && amountOf(line.spent) == null;
  const minimumOnlyRow = line => line.id !== 'heloc' && line.state !== 'not-a-spend-card' && line.cardActivityHold !== true
    && (unobservedNoFeed(line) || provedZeroSpent(line));
  function minimumFigureHtml(line, view) {
    const published = amountOf(line.minimum);
    const reasons = line.minimum && Array.isArray(line.minimum.reasons) ? line.minimum.reasons : [];
    if (published > 0) return `<span class="stack-credit-mn${est(view, trustOf(line.minimum))}">Minimum ${esc(progressMoney(published, hidesShortfall(amountOf(line.minimumPaid), published)))}</span>`;
    if (provedZeroSpent(line) && (published === 0 || reasons.includes('no-minimum-due-in-period'))) {
      return '<span class="stack-credit-mn">$0 spent</span>';
    }
    return published === 0 || (published == null && reasons.includes('no-minimum-due-in-period')) ? '' : dash;
  }
  // The card's reported balance under its name: the published fact at its own trust, never in the pair or a total. A card
  // with no published balance (another period, none reported) has no second line, never a dash or a $0. The credit line has none.
  const balanceLineHtml = (line, view) => line.id !== 'heloc' && amountOf(line.balance) != null
    ? `<small class="stack-credit-bal${est(view, trustOf(line.balance))}" data-stack-credit-row-balance ${balanceAttrs(line)}>${esc(balanceMoney(line))}</small>` : '';

  function holdNote(line, date) {
    if (line.cardActivityHold !== true) return '';
    const when = typeof line.cardActivityAsOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(line.cardActivityAsOf)
      ? ' · As of ' + date(line.cardActivityAsOf) : '';
    return 'Purchases to confirm' + when;
  }
  function lineHtml(line, view, ctx) {
    const r = readLine(line, view);
    return `<li><button class="stack-credit-line" type="button" data-stack-sheet="card:${esc(line.id)}">`
      + `<span class="stack-credit-name"><span class="stack-credit-top"><b>${esc(line.label)}</b></span>`
      + balanceLineHtml(line, view)
      + '</span>'
      // The figure sits on the right, centred on the row, as in the design.
      + `<span class="stack-credit-fig stack-n">${minimumOnlyRow(line) ? minimumFigureHtml(line, view) : figureHtml(r, true)}</span>`
      + `${CHEV}</button></li>`;
  }

  let open = false;
  function cardHtml(reading, ctx) {
    const t = reading.totals, view = reading.view;
    // OD-052 (Dale, 2026-11-25: "it should be [total paid back]/[sum of the card targets]"): both sides are Forecast's
    // published totals over exactly the rows listed below, the HELOC included, never added up here: totals.paidBack over
    // totals.target. The paid side is green only when Forecast publishes totals.targetCovered true (every card's target
    // paid back) and the period is not upcoming. A withheld side is a dash, never a blank or a guessed fill. Every figure
    // displays the same way whatever its trust word (OD-034).
    // The bar is the same ratio, drawn by the shell's one helper.
    // The Credit stack's own head (Dale, 2026-12-08): Forecast's published currentRepaid over currentSpent, each withheld whole
    // when any listed card lacks its figure. The income dropdown keeps totals.paidBack and the minimums.
    const pb = t.currentRepaid && typeof t.currentRepaid === 'object' ? t.currentRepaid : null;
    const paid = pb && num(pb.amount) ? pb.amount : null;
    const tg = t.currentSpent && typeof t.currentSpent === 'object' ? t.currentSpent : null;
    // The published total is printed as Forecast publishes it, except that a total of zero beside a card whose own published
    // target is an unknown zero is no known total: a dash, never "$0" (a presence check on the lines, never a sum).
    const unknownZero = isUnknownZero(tg) || (tg && tg.amount === 0 && reading.lines.some(line => line && line.id !== 'heloc' && !unobservedNoFeed(line) && isUnknownZero(line.target)));
    const target = tg && num(tg.amount) && !unknownZero ? tg.amount : null;
    const covered = paid != null && target != null && paid >= target && target > 0 && COVERAGE_TRUST.includes(pb.trust)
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
    const otherSpending = quietOnly && subLabels.length ? reading.lines.filter(line => line && line.id !== 'heloc'
      && !sub.ids.includes(line.id) && line.cardActivityHold !== true && amountOf(line.spent) > 0
      && COVERAGE_TRUST.includes(trustOf(line.spent))).map(line =>
        esc(line.label) + ' · ' + esc(progressMoney(amountOf(line.spent), true)) + ' spent') : [];
    const subNote = subLabels.length && subLabels.every(Boolean)
      ? '<span class="stack-credit-subtotal" data-stack-credit-subtotal>' + (quietOnly
        ? (otherSpending.length ? otherSpending.join('<br>') : subLabels.map(esc).join(', ') + ' · $0 spent')
        : 'Subtotal for: ' + subLabels.map(esc).join(', ')) + '</span>' : '';
    const paidClass = 'stack-credit-x' + (covered ? ' is-good' : '');
    return `<section class="stack-credit${open ? ' is-open' : ''}" data-stack-credit>`
      + `<button class="stack-credit-head" type="button" data-stack-credit-toggle aria-expanded="${open}">`
      + `<span class="stack-credit-hd${subNote && paid == null && target == null ? ' is-partial' : ''}"><span class="stack-credit-title">Credit</span>`
      + '<span class="stack-credit-sr">repaid current purchases / current purchases</span>'
      + (paid != null || target != null
        ? `<span class="stack-credit-figure stack-n" data-stack-credit-total>${paid != null ? `<span class="${paidClass}">${esc(progressMoney(paid, hidesShortfall(paid, target)))}</span>` : dash}`
          + (target != null ? `<i> / ${esc(progressMoney(target, hidesShortfall(paid, target)))}</i>` : `<i> / ${dash}</i>`) + '</span>'
        : subNote && quietOnly
          ? '<span class="stack-credit-figure stack-n" data-stack-credit-total data-stack-credit-partial>Partial</span>'
        : subNote
          ? `<span class="stack-credit-figure stack-n" data-stack-credit-total data-stack-credit-partial><span class="stack-credit-x">${esc(progressMoney(subPaid, hidesShortfall(subPaid, subTarget)))}</span><i> / ${esc(progressMoney(subTarget, hidesShortfall(subPaid, subTarget)))}</i></span>`
          : '<span class="stack-credit-figure stack-n" data-stack-credit-total data-unpublished>—</span>')
      + subNote + '</span><span class="stack-credit-go">' + CHEV + '</span></button>'
      // A bar with no ratio to draw (a side withheld, or nothing to pay back) is an empty track, never a guessed fill.
      + ((paid != null && target != null && bar(paid, target, 'stack-credit-bar'))
        || '<span class="stack-credit-bar" aria-hidden="true"><i style="width:0%"></i></span>')
      + `<div class="stack-credit-exp"${open ? '' : ' inert'}><div><ul class="stack-credit-list">`
      + reading.lines.map(line => lineHtml(line, view, ctx)).join('') + '</ul></div></div></section>';
  }

  // The sheet's view of one line (stack-sheet.js asks for it with its own helpers): the same "X / target" figure as the
  // row, in the same colour, then the target's breakdown in plain words (OD-028): "New charges" (the card's Spent),
  // "Minimum" (with its ✓ when covered, "Not due this period" when no minimum is due), "Paid back" (the row's X), "Over the limit by"
  // (only when the card is over), and "Target", each Forecast's published figure; then the dated transactions.
  // "Over the limit by": Forecast's published part of the target, printed only when the card is over (a positive amount).
  const overLimitRow = (line, view, rowHtml, soft) => {
    const by = line.target && typeof line.target === 'object' ? amountOf({ amount: line.target.overLimitBy }) : null;
    return by != null && by > 0 ? rowHtml('Over the limit by', soft(repaymentMoney(by), est(view, trustOf(line.target)))) : '';
  };
  // "Target": the published repayment target with its own trust; a withheld target is a dash.
  const targetRow = (line, view, rowHtml, soft) => {
    const target = amountOf(line.target);
    // The plain published target; an unknown zero is the dash, never "$0".
    return rowHtml('Target', target != null && !isUnknownZero(line.target)
      ? soft(progressMoney(target, target === amountOf(line.minimum) && hidesShortfall(amountOf(line.minimumPaid), target)), est(view, trustOf(line.target))) : dash);
  };
  function unconfirmedPaymentsHtml(payments, h) {
    const noticed = Array.isArray(payments) ? payments.filter(payment => payment.silentDestination !== true) : [];
    if (!noticed.length) return '';
    const label = payment => payment.amount < 0 ? 'Reversal, card unidentified'
      : payment.reason === 'card-payment-destination-conflict' ? 'Conflicting card destinations' : 'Card unidentified';
    return '<section data-stack-unconfirmed-payments><h4 class="stack-sheet-txh">Unconfirmed payments</h4>'
      + '<ul class="stack-sheet-tx">' + noticed.map(payment =>
        '<li><span class="stack-sheet-txd">' + h.esc(h.date(payment.date)) + '</span>'
        + '<span class="stack-sheet-txl">Paying account · ' + label(payment) + '</span>'
        + '<span class="stack-sheet-txa stack-n">' + h.esc(h.txMoney(payment.amount)) + '</span></li>'
      ).join('') + '</ul></section>';
  }
  function cardTransactionsHtml(line, tx, h) {
    const { esc: escape, txMoney, date: formatDate } = h;
    const paymentTitle = window.DisplayName && window.DisplayName.CARD_PAYMENT_TITLE;
    const heading = '<h4 class="stack-sheet-txh" aria-label="Card transactions">Transactions</h4>';
    const item = (t, payer = false) => {
      // Paying-side rows carry no ledger text. Card-side receipts still show their
      // existing evidence type, never as a second payment in the main list.
      const printed = txMoney(t.amount);
      const shown = payer ? '+' + printed : t.payment ? printed.replace(/^−/, '+') : printed;
      const paymentLabel = t.amount < 0 && !t.pending ? 'Card-side receipt' : 'Card-side entry';
      return `<li class="${payer ? 'is-sent' : t.payment ? 'is-pay' : ''}${t.pending ? ' is-pending' : ''}">`
        + `<span class="stack-sheet-txd">${escape(formatDate(t.date))}</span><span class="stack-sheet-txl">`
        + `${t.pending ? PENDING_DOT : ''}${escape(payer ? 'Payment sent' : t.payment && paymentTitle ? paymentTitle : t.name || '')}`
        + (!payer && t.payment ? `<br><small>${paymentLabel}</small>` : '') + '</span>'
        + `<span class="stack-sheet-txa stack-n">${escape(shown)}</span></li>`;
    };
    const list = (rows, payer = false) => rows.length ? '<ul class="stack-sheet-tx">' + rows.map(t => item(t, payer)).join('') + '</ul>' : '';
    const activity = line.activity;
    // Saved lines from before D10 do not have a payer list. Don't manufacture one
    // from their card receipts, or claim they establish the current movements.
    if (!activity) return heading + (line.cardActivityHold === true
      ? '<p>' + dash + '</p>' + (tx.length ? '<details><summary>Earlier card-side evidence</summary>' + list(tx) + '</details>' : '')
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
    add(activity.payments, true, 1);
    add(pending, true, 2);
    const day = entry => String(entry.row && entry.row.date || '');
    entries.sort((a, b) => day(a).localeCompare(day(b)) || (a.row.pending === true) - (b.row.pending === true) || a.group - b.group);
    const withheld = (Array.isArray(activity.charges) ? '' : '<p>' + dash + '</p>')
      + (Array.isArray(activity.payments) ? '' : '<p>' + dash + '</p>');
    const none = !entries.length && !withheld
      ? '<p>No charges recorded.</p><p>No attributed posted payments.</p>' : '';
    return `<section data-credit-activity="transactions">${heading}${dated}`
      + (entries.length ? '<ul class="stack-sheet-tx">' + entries.map(entry => item(entry.row, entry.payer)).join('') + '</ul>' : '')
      + withheld + none + '</section>';
  }
  // The owner's card-sheet rows (2026-12-10): Spent this pay period, Paid this pay period, to the minimum, Paid back,
  // Still to pay back, then the over-the-limit, Target and earlier-purchases rows where they apply. Each prints one figure
  // Forecast already publishes; nothing is added or subtracted here.
  // Two published amounts are the same figure when they are equal as published (both are whole cents from Forecast).
  const sameFigure = (a, b) => num(a) && num(b) && a === b;
  // Spent, Paid back and Still to pay back print to the cent together when all three published figures print and any one of them
  // has cents (so the printed rows add up the way Forecast published them). Otherwise each row keeps its usual format: whole
  // dollars, and a withheld figure stays a dash. A display choice only: the published amounts are never changed or combined here.
  const hasCents = v => !Number.isInteger(v);
  // The group's own opt-in: every row of the three prints to the cent, whole amounts included ($80.00 beside $20.50).
  const groupMoney = v => window.StackBlocks.money(v, { fixedCents: true });
  function cardRows(line, r, view, rowHtml, soft, formatMoney) {
    const still = amountOf(line.currentPurchaseRemainder);
    const together = r.repaidCurrent && r.spent != null && r.x != null && still != null
      && [r.spent, r.x, still].some(hasCents);
    let out = '';
    if (r.spent != null) out += rowHtml('Spent this pay period', soft(together ? groupMoney(r.spent) : formatMoney(r.spent), est(view, trustOf(line.spent))));
    // Posted payments only (Forecast's qualified paying-side total, passed through as postedPaymentSent): a pending payment
    // is never in it. Not published (an estimate, a gap, nothing sent) prints the dash, never $0.
    const sent = amountOf(line.postedPaymentSent);
    out += rowHtml('Paid this pay period', sent != null ? soft(progressMoney(sent, hidesShortfall(sent, r.min)), est(view, trustOf(line.postedPaymentSent))) : dash);
    // The part of the payments that went to the minimum is Forecast's minimumPaid; the tick is the existing published
    // coverage flag (posted payments only). A minimum not due and an unknown one stay different.
    const toMinimum = amountOf(line.minimumPaid);
    out += rowHtml('To the minimum', r.min != null
      ? (toMinimum != null ? soft(progressMoney(toMinimum, hidesShortfall(toMinimum, r.min)), est(view, trustOf(line.minimumPaid))) : dash)
        + (r.ok ? ' ' + soft('✓', r.tickSoft) : '')
      : r.notDue ? 'Not due this period' : dash);
    if (r.x != null) out += rowHtml('Paid back', (r.paidPending ? PENDING_MARK : '')
      + soft(together ? groupMoney(r.x) : paidMoney(r), est(view, trustOf(r.sentOnly ? line.confirmedPaymentSent : r.repaidCurrent ? line.currentPurchaseRepayment : line.paidBack))));
    // The sheet's one current-purchase remainder, Forecast's published Spent minus current-purchase Paid back (never the broader
    // stillToPayBack, which counts every payment against the whole repayment target). Withheld or absent prints the dash, never $0.
    out += rowHtml('Still to pay back', still != null
      ? soft(together ? groupMoney(still) : repaymentMoney(still), est(view, trustOf(line.currentPurchaseRemainder))) : dash);
    out += overLimitRow(line, view, rowHtml, soft);
    // The Target row only where it says something the Spent row does not: hidden when both qualified figures are present and equal.
    const target = amountOf(line.target), spent = amountOf(line.spent);
    const repeats = target != null && spent != null && !isUnknownZero(line.target) && sameFigure(target, spent)
      && trustOf(line.target) !== 'unavailable' && trustOf(line.spent) !== 'unavailable';
    if (!repeats) out += targetRow(line, view, rowHtml, soft);
    out += tailRows(line, r, view, rowHtml, soft);
    return out;
  }
  // The rows after the target: earlier purchases still to repay, and the coverage line when charges are not known.
  function tailRows(line, r, view, rowHtml, soft) {
    return (!line.cardActivityHold && amountOf({ amount: line.target?.priorPurchaseRemaining }) > 0
      ? rowHtml('Earlier purchases to repay', soft(repaymentMoney(line.target.priorPurchaseRemaining), est(view, trustOf(line.target)))) : '')
      + (r.chargesUnavailable && line.stillToPayBack?.amount === null ? rowHtml('Repayment coverage', 'Not yet known') : '');
  }
  // The line of credit and a held card keep their earlier rows and words exactly.
  function oldRows(line, r, view, rowHtml, soft, formatMoney, heloc) {
    return (!heloc && r.spent != null ? rowHtml('New charges', soft(formatMoney(r.spent), est(view, trustOf(line.spent)))) : '')
      + (r.min != null
        ? rowHtml('Minimum', soft(repaymentMoney(r.min), r.minSoft) + (r.ok ? ' ' + soft('✓', r.tickSoft) : ''))
        : rowHtml('Minimum', r.notDue ? 'Not due this period' : dash))
      + (!heloc && r.x != null ? rowHtml(r.sentOnly ? 'Confirmed payment sent' : 'Paid back',
        (r.paidPending ? PENDING_MARK : '') + soft(paidMoney(r), est(view, trustOf(r.sentOnly ? line.confirmedPaymentSent : r.repaidCurrent ? line.currentPurchaseRepayment : line.paidBack)))) : '')
      + (heloc ? '' : overLimitRow(line, view, rowHtml, soft) + targetRow(line, view, rowHtml, soft))
      + (heloc ? '' : tailRows(line, r, view, rowHtml, soft));
  }
  function sheetHtml(line, h, view) {
    const heloc = line.id === 'heloc';
    const r = readLine(line, view);
    // The sheet's own helpers (stack-sheet.js): escape and the shell's money and date formats.
    const { esc: escape, money: formatMoney, date: formatDate, head } = h;
    const rowHtml = (label, valueHtml) => `<div><dt>${escape(label)}</dt><dd class="stack-n">${valueHtml}</dd></div>`;
    // cls is the shell's trust treatment (StackBlocks.estClass: now always ''), a class token from this file's fixed vocabulary.
    const soft = (text, cls) => { const tokens = cls.trim(); return `<span class="${tokens}">${escape(text)}</span>`; };
    const tx = Array.isArray(line.transactions) ? line.transactions : [];
    return head('Credit', line.label || '')
      + (line.cardActivityHold === true ? '<p>' + escape(holdNote(line, formatDate)) + '</p>' : '')
      + (r.x != null || r.target != null || r.min != null || !balanceShown(line)
        ? `<div class="stack-sheet-big stack-credit-big stack-n">${figureHtml(r)}</div>`
        : `<div class="stack-sheet-big stack-n${est(view, trustOf(line.balance))}" data-stack-credit-balance ${balanceAttrs(line)}>${escape(balanceMoney(line))}</div>`)
      + '<dl>' + (heloc || line.cardActivityHold === true ? oldRows(line, r, view, rowHtml, soft, formatMoney, heloc) : cardRows(line, r, view, rowHtml, soft, formatMoney))
      + '</dl>'
      + (heloc ? '' : cardTransactionsHtml(line, tx, h) + unconfirmedPaymentsHtml(view?.stackSummary?.credit?.unconfirmedPayments, h));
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
