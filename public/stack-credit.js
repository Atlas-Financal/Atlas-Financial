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
  const paidMoney = r => progressMoney(r.x, r.exactPayment || hidesShortfall(r.x, r.target));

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
    // the target and the carry are separate from spending progress.
    if (line.id !== 'heloc' && line.state !== 'not-a-spend-card' && !out.sentOnly) {
      const payment = line.paymentAboveSpending || line.currentPurchaseRepayment;
      const repaid = amountOf(payment);
      out.exactPayment = !!line.paymentAboveSpending;
      out.x = repaid;
      out.paidPending = false;
      out.xSoft = est(view, trustOf(payment));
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
  // Direction belongs on the transactions. Progress is an unsigned pair.
  const spentName = r => progressMoney(r.target, r.exactPayment || r.x == null || hidesShortfall(r.x, r.target));
  const figureHtml = (r, onRow) => {
    // Class tokens only, from this file's fixed vocabulary: the tone ('', 'good', 'bad') and the shell's trust treatment
    // (StackBlocks.estClass: now always ''), never a published string.
    const tone = r.tone ? ` is-${r.tone}` : '';
    const xSoft = r.x == null ? '' : r.xSoft;
    const targetSoft = r.targetSoft;
    return (r.paidPending ? PENDING_MARK : '')
      + `<span class="stack-credit-x${tone}${xSoft}"${r.x == null ? '' : ` role="img" aria-label="${esc(xName(r))}"`}>${r.x == null ? dash : esc(paidMoney(r))}</span>`
      + (r.target != null ? `<i class="stack-credit-of${targetSoft}"${onRow && r.repaidCurrent ? ` role="img" aria-label="Spent ${esc(spentName(r))}"` : ''}> / ${esc(spentName(r))}</i>` : r.targetOff ? `<i class="stack-credit-of"> / ${dash}</i>` : '');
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

    return published === 0 || (published == null && reasons.includes('no-minimum-due-in-period')) ? '' : dash;
  }
  // The card's reported balance under its name: the published fact at its own trust, never in the pair or a total. A card
  // with no published balance (another period, none reported) has no second line.
  const balanceLineHtml = (line, view) => amountOf(line.balance) != null
    ? `<small class="stack-credit-bal${est(view, trustOf(line.balance))}" data-stack-credit-row-balance ${balanceAttrs(line)}>${esc(balanceMoney(line))}</small>` : '';

  function holdNote(line, date) {
    if (line.cardActivityHold !== true) return '';
    const when = typeof line.cardActivityAsOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(line.cardActivityAsOf)
      ? ' · As of ' + date(line.cardActivityAsOf) : '';
    return 'Purchases to confirm' + when;
  }
  function lineHtml(line, view, ctx) {
    const r = readLine(line, view);
    const quietLoan = line.id === 'heloc' && r.notDue && r.x === 0 && !r.paidPending;
    const progress = quietLoan ? '' : minimumOnlyRow(line) ? minimumFigureHtml(line, view) : figureHtml(r, true);
    return `<li><button class="stack-credit-line" type="button" data-stack-sheet="card:${esc(line.id)}">`
      + `<span class="stack-credit-name"><span class="stack-credit-top"><b>${esc(line.label)}</b></span>`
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
    const subNote = subLabels.length && subLabels.every(Boolean)
      ? '<span class="stack-credit-subtotal" data-stack-credit-subtotal>' + (quietOnly
        ? 'Some repayments are unknown' : 'Subtotal for ' + subLabels.map(esc).join(', ')) + '</span>' : '';
    const paidClass = 'stack-credit-x' + (covered ? ' is-good' : '');
    return `<section class="stack-credit${open ? ' is-open' : ''}" data-stack-credit>`
      + `<button class="stack-credit-head" type="button" data-stack-credit-toggle aria-expanded="${open}">`
      + '<span class="stack-credit-hd"><span class="stack-credit-title">Credit</span>'
      + '<span class="stack-credit-sr">paid back / spent this pay period</span>'
      + (paid != null || target != null
        ? `<span class="stack-credit-figure stack-n" data-stack-credit-total>${paid != null ? `<span class="${paidClass}">${esc(progressMoney(paid, hidesShortfall(paid, target)))}</span>` : dash}`
          + (target != null ? `<i> / ${esc(progressMoney(target, hidesShortfall(paid, target)))}</i>` : `<i> / ${dash}</i>`) + '</span>'
        : subNote && !quietOnly
          ? `<span class="stack-credit-figure stack-n" data-stack-credit-total data-stack-credit-partial><span class="stack-credit-x">${esc(progressMoney(subPaid, hidesShortfall(subPaid, subTarget)))}</span><i> / ${esc(progressMoney(subTarget, hidesShortfall(subPaid, subTarget)))}</i> <small>Subtotal</small></span>`
          : '<span class="stack-credit-figure stack-n" data-stack-credit-total data-unpublished>— / —</span>')
      + '</span><span class="stack-credit-go">' + CHEV + '</span></button>'
      // A bar with no ratio to draw (a side withheld, or nothing to pay back) is an empty track, never a guessed fill.
      + ((paid != null && target != null && bar(paid, target, 'stack-credit-bar'))
        || '<span class="stack-credit-bar" aria-hidden="true"><i style="width:0%"></i></span>')
      + `<div class="stack-credit-exp"${open ? '' : ' inert'}><div>` + subNote + '<ul class="stack-credit-list">'
      + reading.lines.filter(Boolean).map(line => lineHtml(line, view, ctx)).join('') + '</ul>'
      + paymentExceptions(view.stackSummary?.credit?.unconfirmedPayments) + '</div></div></section>';
  }

  function paymentExceptions(payments) {
    const issues = (Array.isArray(payments) ? payments : []).filter(p => p && p.silentDestination !== true && num(p.amount));
    if (!issues.length) return '';
    const when = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    return '<details class="stack-credit-issues" data-stack-unconfirmed-payments><summary>Unconfirmed payments</summary>'
      + issues.map(p => {
        const label = p.amount < 0 ? 'Reversal, card unidentified' : p.reason === 'card-payment-destination-conflict'
          ? 'Conflicting card destinations' : 'Card unidentified';
        const time = Date.parse(p.date + 'T12:00:00Z');
        return '<p>' + (Number.isFinite(time) ? esc(when.format(time)) + ' · ' : '') + label + ' ' + esc(progressMoney(p.amount, true)) + '</p>';
      }).join('') + '</details>';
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
  // Only Forecast supplies the three figures. A missing operand stays
  // unavailable, even when another part of the card is known.
  function sheetHtml(line, h, view) {
    const { esc: escape, date: formatDate, head } = h;
    const payment = line.paymentAboveSpending || line.currentPurchaseRepayment;
    // A statement minimum can still be open when payments equal or
    // exceed spending. Use Forecast's remaining obligation in either case.
    const remainder = amountOf(line.currentPurchaseRemainder);
    const left = amountOf(line.spent) > 0 && line.minimumCovered?.value === false && num(remainder)
      && (remainder === 0 || amountOf(line.minimumRemainder) > remainder)
      ? line.stillToPayBack : line.currentPurchaseRemainder;
    const together = [line.spent, payment, left].map(amountOf);
    const exact = together.every(num) && together.some(n => !Number.isInteger(n));
    const item = (label, figure) => {
      const value = amountOf(figure);
      return `<div><dt>${escape(label)}</dt><dd class="stack-n">${value == null ? dash : escape(exact
        ? window.StackBlocks.money(value, { fixedCents: true }) : progressMoney(value, true))}</dd></div>`;
    };
    const tx = Array.isArray(line.transactions) ? line.transactions : [];
    const loan = line.id === 'heloc';
    const onlyMinimum = loan || (minimumOnlyRow(line) && amountOf(line.minimum) > 0);
    const rows = onlyMinimum
      ? item('Minimum', line.minimum) + item('Paid back', line.minimumPaid) + item('Still owing', line.minimumRemainder)
      : item('Spent', line.spent) + item('Paid back', payment)
        + item('Still owing', left);
    return head('Credit', line.label || '')
      + (line.cardActivityHold === true ? '<p>' + escape(holdNote(line, formatDate)) + '</p>' : '')
      + '<dl>' + rows + '</dl>'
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
