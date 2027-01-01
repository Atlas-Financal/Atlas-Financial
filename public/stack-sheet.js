/* Stack Wallet block 'sheet' (B4): the bottom sheet for a tapped line item.
 *
 * Any block marks a tappable row with data-stack-sheet="<kind>:<id>"; this block opens the sheet for it with that
 * item's published fields from the selected pay period. Blocks never call each other.
 *   bill:<id>@<date>   a row of the selected view's bills (mortgage:<id>@<date> reads the same way); its amounts come
 *                      from Forecast's billHistory (#1446), the one source for an occurrence's amount and trust
 *   budget:<id>        a row of the selected view's householdBudget, with the transactions Forecast counted into its Spent
 *   card:<id>          a credit line (window.StackCredit.line(ctx, id), the credit block's one Forecast reading)
 *   savings:<id>       the selected Savings item's published tagged spending and matching rows
 * Escape, the close button, the scrim or a swipe down closes it; focus returns to the row.
 *
 * L-001: prints only what Forecast publishes. No arithmetic on money; a field that is not published prints nothing.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.StackBlocks) return;
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = v => typeof v === 'number' && Number.isFinite(v);
  // The page's one money format (StackBlocks.money, whole dollars). Nothing for an unpublished amount.
  const money = v => window.StackBlocks.money(v);
  const pairMoney = (v, beside) => window.StackBlocks.pairMoney(v, beside); // spent / planned, as on the row and the head
  const txMoney = v => window.StackBlocks.money(v, { cents: true }); // a transaction line, to the cent
  const day = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const date = iso => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso) ? day.format(new Date(`${iso}T12:00:00Z`)) : '');

  let ctx = null, lastRow = null, container = null;
  let openKey = null, openPeriod = null;
  // Forecast's creditDisplayView adds the Credit pair to a finished or upcoming period, as the Credit card draws it.
  const drawn = v => (typeof ForecastCardPeriod !== 'undefined' && ForecastCardPeriod.creditDisplayView ? ForecastCardPeriod.creditDisplayView(v) : v);
  const view = () => (ctx && ctx.recommendation && Array.isArray(ctx.recommendation.payPeriodViews)
    ? drawn(ctx.recommendation.payPeriodViews.find(v => v && v.start === ctx.selectedPeriodKey)) : null) || null;
  // cls: the shell's trust treatment for the value (StackBlocks.estClass: now always ''), from the value's published trust.
  // labelCls: the same treatment for a label that carries a figure of its own (Credit's "Minimum $30").
  const row = (label, value, cls = '', labelCls = '') => {
    if (value === '' || value == null) return '';
    // Class tokens only: the shell's trust treatment (StackBlocks.estClass: now always ''), never a published string.
    const labelClass = labelCls.trim();
    return `<div><dt${labelClass ? ` class="${labelClass}"` : ''}>${esc(label)}</dt><dd class="stack-n${cls}">${esc(value)}</dd></div>`;
  };
  const est = (trust, v) => (window.StackBlocks.estClass ? window.StackBlocks.estClass(trust, v) : '');

  // The kicker names the kind and the selected pay period's range ("Bill · Nov 13 – 26"), the shell's one range label.
  // A Savings item does not belong to one pay period: only its kind (Dale, December 30, 2026). The mortgage's and the cards' sheets need
  // no dates there either (Dale, the same day), and a kind that only repeats the name below it is left out.
  function head(kicker, title, under = '') {
    const v = view(), range = !['Savings', 'Mortgage', 'Credit'].includes(kicker) && v && window.StackBlocks.rangeLabel ? window.StackBlocks.rangeLabel(v) : '';
    return '<div class="stack-sheet-grab" aria-hidden="true"></div><div class="stack-sheet-head"><div>'
      + (!range && kicker === title ? '' : `<small class="stack-sheet-kicker">${esc(range ? `${kicker} \u00b7 ${range}` : kicker)}</small>`) + `<h3 id="stack-sheet-title">${esc(title)}</h3>${under ? `<small class="stack-sheet-due">${esc(under)}</small>` : ''}</div>`
      + '<button class="stack-sheet-close" type="button" data-stack-sheet-close aria-label="Close">'
      + '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>'
      + '</button></div>';
  }

  // A bill: its published amount, and a green check only when its payment is confirmed (billHistory paidConfirmed: posted,
  // exactly the plan; owner, Dale 2026-11-20 on #1465, 7046237901; no Paid or Not paid word, nothing otherwise). An unpaid bill also shows its scheduled date and planned paying account, each
  // alone with no label word (owner, 2026-11-20: no explanatory text). A paid bill shows neither: next to the check they
  // would read as when and from where it was paid (bill.date is the schedule, payerLabel the plan; Atlas on #1444).
  // The active bill's (or the mortgage's, #1762) confirmed posting uses the transaction date from the existing BillDetail evidence.
  //
  // The headline and earlier amounts come from Forecast's billHistory (#1446; lead ruling, 2026-11-20): every published occurrence,
  // newest first, each { date, amount, amountBasis, trust, paidState } with its amount and trust together. The headline is
  // this occurrence's entry (same date); with no entry, or an unpublished amount, it is a dash, never bill.amount and never
  // $0. Below it, the bill's past occurrences: those dated before this one and on or before Forecast's observation date
  // (data.meta.asOf, the date recommend ran with), so a future schedule is never listed as past. Each shows its date,
  // amount (soft when estimated, a dash when unpublished) and a check when paid, no words. A paid occurrence whose
  // amount is still the schedule (amountBasis 'schedule': a pending payment, no actual posted) shows the check with a
  // dash, never the scheduled amount, which beside the check would read as the amount paid (Atlas on #1453). The page
  // joins nothing across periods and reads the basis only to withhold.
  const dueDay = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  // The day by which an open Savings item has to be funded (Dale, December 30, 2026): the date the plan holds, under the item's name in its row
  // and in its sheet. A finished or paid item has none, and an item without a date says nothing.
  const dueText = item => (item && !item.completed && !item.ownerPaid && !item.linkedPaid && /^\d{4}-\d{2}-\d{2}$/.test(item.dueOn || '')
    ? dueDay.format(new Date(`${item.dueOn}T12:00:00Z`)) : '');
  // Beside a paid mortgage's check: the day of the next payment still to come, from the periods' own mortgage rows (Dale, December 30, 2026).
  // Nothing where no later payment is published.
  function nextMortgage(bill) {
    const day = ctx?.data?.meta?.asOf, dates = (ctx?.recommendation?.payPeriodViews || []).flatMap(period => period?.bills || [])
      .filter(row => row && row.id === bill.id && row.paidState !== 'paid' && row.status !== 'PAID' && typeof row.date === 'string' && row.date > bill.date
        && (typeof day !== 'string' || row.date >= day)).map(row => row.date).sort();
    return dates.length ? `<span class="stack-sheet-next stack-n">Next payment ${esc(date(dates[0]))}</span>` : '';
  }
  // Under a card's name: the day its minimum is due (Dale, December 30, 2026). The day of this period's minimum while something of it is still
  // open, else the next one after it; a finished period has its own day alone. Only a row Forecast marks as this card's minimum names a day (a saved period's
  // rows carry no mark: there the plan's own row does), by its scheduled day. An open minimum without a day of its own says nothing.
  function minimumDue(line, v) {
    const cards = new Map((ctx?.data?.plan?.obligations || []).filter(row => row && row.debtId).map(row => [row.id, row.debtId]));
    const finished = v.role === 'lookback' || v.timelineRole === 'past' || !!v.capturedClose, dueOn = row => row.scheduledDate || row.date;
    const isMinimum = row => (row.stackBillPart ? row.stackBillPart === 'cardMinimum' && row.stackBillDebtId === line.id : finished && cards.get(row.id) === line.id);
    const days = period => (period?.bills || []).filter(row => row && isMinimum(row) && /^\d{4}-\d{2}-\d{2}$/.test(dueOn(row) || '')).map(dueOn).sort();
    const asked = line.minimum?.amount, met = num(asked) && num(line.minimumPaid?.amount) && line.minimumPaid.amount >= asked;
    const own = days(v)[0], open = num(asked) && asked > 0 && !met;
    const next = finished || open ? null : (ctx?.recommendation?.payPeriodViews || []).filter(period => period.start > v.start).flatMap(days).sort()[0];
    const day = own && (finished || !met) ? own : next;
    return day ? 'Minimum due ' + date(day) : '';
  }
  const plain = (value, cls = '') => (value ? `<p class="stack-sheet-plain${cls}">${esc(value)}</p>` : '');
  const DASH = '<span role="img" aria-label="not available">\u2014</span>';
  const CHECK = '<span class="stack-sheet-check" role="img" aria-label="Paid">\u2713</span>';
  function occurrences(id) {
    const all = ctx && ctx.recommendation && ctx.recommendation.billHistory;
    const list = all && typeof all === 'object' && Object.prototype.hasOwnProperty.call(all, id) ? all[id] : null;
    return Array.isArray(list) ? list.filter(e => e && typeof e === 'object' && typeof e.date === 'string') : [];
  }
  // An entry's amount as printed beside its paid state: nothing to show when unpublished, or when it is a schedule on a
  // paid occurrence.
  const shownAmount = (entry, paid) => (entry && num(entry.amount) && !(paid && entry.amountBasis === 'schedule') ? entry.amount : null);
  const amountHtml = amount => (amount === null ? DASH : esc(money(amount)));
  // The tapped row's occurrence identity, as Forecast keys billHistory (#1455, billOccurrenceIdentity): its occurrenceKey
  // when it publishes one for this bill, else id@scheduledDate, else id@date. Never inferred from a similar date or amount.
  const rowOccurrence = bill => (typeof bill.occurrenceKey === 'string' && bill.occurrenceKey.startsWith(bill.id + '@')
    ? bill.occurrenceKey : `${bill.id}@${typeof bill.scheduledDate === 'string' && bill.scheduledDate ? bill.scheduledDate : bill.date}`);
  // The one rule for what a bill sheet's headline shows (the Bills card reads it, through StackSheet.billHeadline, to
  // know whether the sheet carries a row's estimate): this occurrence's own entry and the amount printed for it, or a
  // null amount (the dash).
  // The row and its sheet use the same qualified first evidence (OD-089).
  // This is a household payment mark and never invents a bank posting date.
  const paidAtFirstEvidence = bill => bill.stackBillPaid === true
    && (bill.stackBillPaymentEvidence === 'sorted-pending' || bill.stackBillPaymentEvidence === 'pending-category');
  const pendingBillEvidence = bill => bill.stackBillPaymentEvidence === 'pending-tied'
    || (bill.stackBillPaymentEvidence === 'pending'
      && (bill.paymentPending === true || bill.status === 'pending' || bill.settlement === 'pending'));
  const showBillSchedule = bill => pendingBillEvidence(bill)
    || (bill.stackBillPart !== 'cardMinimum' && bill.stackBillPaid === false
      && bill.stackBillPaymentEvidence === 'pending');
  function billHeadline(bill) {
    const paid = bill.paidState === 'paid' && !showBillSchedule(bill);
    const list = occurrences(bill.id);
    const identity = rowOccurrence(bill);
    const keyed = list.some(e => typeof e.occurrence === 'string');
    const match = keyed ? list.find(e => e.occurrence === identity) : list.find(e => e.date === bill.date);
    const entry = match && match.paidState === bill.paidState && match.date === bill.date ? match : null;
    // A captured row's own movement is precisely what the Bills card
    // prints, not a new match. The history list keeps only the latest copy
    // of an occurrence; it may no longer describe this saved copy at all.
    // A schedule on a paid occurrence is not a recorded posted amount.
    const captured = !!view()?.capturedClose;
    const savedAmount = captured && num(bill.movement)
      && ['calculated', 'estimated'].includes(bill.displayAmountTrust)
      && !(paid && bill.displayAmountBasis === 'schedule') ? (bill.movement < 0 ? -bill.movement : bill.movement) : null;
    const amount = captured ? savedAmount : paidAtFirstEvidence(bill) && num(bill.stackBillAmount) ? bill.stackBillAmount
      : pendingBillEvidence(bill) && !bill.stackBillPaid && entry?.amountBasis === 'schedule' ? null : shownAmount(entry, paid);
    return { list, identity, keyed, match, entry, amount, trust: captured ? (savedAmount === null ? null : bill.displayAmountTrust) : entry?.trust };
  }
  // Active fixed bills. Forecast already proved the posting and the
  // balance still due; never substitute today's proof into a saved close:
  // that one has the two figures it was saved with.
  function partialBillAmounts(bill, v) {
    const print = value => Number.isInteger(value) ? money(value) : txMoney(value);
    if (v?.capturedClose) {
      return bill?.kind === 'bill' && bill.status === 'still due' && bill.settlement === 'represented' && num(bill.actual) && bill.actual > 0
        && num(bill.remaining) && bill.remaining > 0 ? { paid: print(bill.actual), left: print(bill.remaining) } : null;
    }
    if (v?.role !== 'active' || v.capturedClose || bill?.kind !== 'bill'
        || bill.partlyPaidRemainder !== true || bill.paymentState !== 'partly-paid' || bill.shortfallTrust !== 'calculated'
        || bill.stackBillPaid !== false || !num(bill.actual) || bill.actual <= 0
        || !num(bill.remaining) || bill.remaining <= 0) return null;
    return { paid: print(bill.actual), left: print(bill.remaining) };
  }
  function billConflictText(conflict) {
    if (conflict?.reason === 'links') return 'Payment also linked to ' + conflict.name;
    if (conflict?.reason === 'account') return 'Payment from a different account';
    if (conflict?.reason === 'renamed') return 'Payment category changed to “' + conflict.name + '”';
    if (conflict?.reason === 'removed') return conflict.name
      ? 'Payment category “' + conflict.name + '” removed' : 'Payment category removed';
    return '';
  }
  function payerText(bill) {
    const label = window.DisplayName?.payerWords(bill.payerLabel) ?? (bill.payerLabel || '');
    return label;
  }
  function billHtml(bill, kicker, v) {
    const activeBill = kicker === 'Bill' && v.role === 'active' && !v.capturedClose
      && bill.partlyPaidRemainder !== true && !(bill.excess > 0)
      && bill.status !== 'pending';
    let observed = activeBill && bill.paymentState !== 'partly-paid' ? bill.unconfirmedPaymentDetail : null;
    // Keep the plan as the headline when the row still reserves it.
    // Only a single matching payment can supply the posted date.
    if (activeBill && !observed && bill.stackBillPaid === false && bill.stackBillPaymentEvidence === 'posted-differs'
        && num(bill.actual) && bill.actual > 0 && num(bill.stackBillAmount) && bill.actual < bill.stackBillAmount) {
      const posted = window.BillDetail?.evidence?.(bill, ctx.data)?.payments?.filter(p => p.pending === false) || [];
      observed = { linkedPosting: true, planned: bill.stackBillAmount, plannedTrust: bill.stackBillAmountTrust, amount: bill.actual,
        trust: bill.actualTrust, date: posted.length === 1 && posted[0].amount === bill.actual ? posted[0].date : null };
    }
    const pending = pendingBillEvidence(bill), payer = payerText(bill);
    const paid = !observed && !showBillSchedule(bill) && bill.paidState === 'paid';
    // #2742: a saved mortgage's headline reads its own captured proof,
    // just like a historical row. A PAID status alone does not prove the
    // whole payment; today's history cannot supply this older tick.
    const savedMortgage = kicker === 'Mortgage' && !!v.capturedClose;
    // This occurrence's entry, found by identity (a statement may have moved its date; a coinciding date never borrows
    // another occurrence). Only a history that publishes no identity at all falls back to the date. The entry is shown
    // only when it describes this same copy of the occurrence: the row's own date and paid state. A saved close's copy
    // (its old date, or its unpaid state) never shows the current copy's amount; the headline is a dash instead
    // (Atlas on #1455 and #1456).
    const { list, identity, keyed, match, entry, amount: headAmount, trust: headlineTrust } = billHeadline(bill);
    const asOf = ctx && ctx.data && ctx.data.meta && typeof ctx.data.meta.asOf === 'string' ? ctx.data.meta.asOf : null;
    const earlier = asOf ? list.filter(e => e !== match && (!keyed || e.occurrence !== identity) && e.date < bill.date && e.date <= asOf) : [];
    const linked = (kicker === 'Bill' || kicker === 'Mortgage') && v.role === 'active' && !v.capturedClose && entry?.paidConfirmed === true
      ? window.BillDetail?.evidence?.(bill, ctx.data)?.payments || [] : [];
    const history = linked.filter(payment => !payment.pending || paidAtFirstEvidence(bill)).map(payment => ({
      date: payment.date, amount: payment.amount, amountBasis: 'posted-actual',
      trust: entry.trust, paidState: 'paid', paidConfirmed: true,
    })).concat(earlier);
    // The history key stays the scheduled occurrence. On this same served
    // picture a uniquely linked posting can supply its display date, just
    // as it does in the active sheet; never borrow it into a captured close.
    const historyDay = e => {
      if (!earlier.includes(e) || v.capturedClose || e.paidConfirmed !== true) return e.date;
      const payments = window.BillDetail?.evidence?.({ id: bill.id, date: e.date }, ctx.data)?.payments;
      const payment = payments?.length === 1 ? payments[0] : null;
      return payment?.pending === false && payment.amount > 0 && payment.amount === e.amount
        ? payment.date : e.date;
    };
    const partial = kicker === 'Bill' ? partialBillAmounts(bill, v) : null;
    const occurrenceDate = date(bill.date);
    const dueDate = kicker === 'Bill' && !paid ? date(bill.scheduledDue) : '';
    const dates = dueDate && occurrenceDate && bill.scheduledDue !== bill.date
      ? '<dl>' + row('Due date', dueDate) + row('Occurrence date', occurrenceDate) + '</dl>'
      : observed?.date && observed.date === bill.date ? '' : plain(occurrenceDate, ' stack-n');
    const label = window.StackBlocks.billLabel ? window.StackBlocks.billLabel(ctx?.recommendation, bill) : bill.label;
    return head(kicker, (window.StackBlocks.billName ? window.StackBlocks.billName(label) : label) || 'Bill')
      + (partial ? '<dl>' + row('Paid', partial.paid) + row('Left', partial.left) + '</dl>'
        : observed ? plain('Planned')
          + `<div class="stack-sheet-big stack-n${est(observed.plannedTrust, v)}">${amountHtml(observed.planned)}</div>`
          + '<dl>' + row(observed.linkedPosting ? 'Posted payment' : 'Payment\u00a0*', txMoney(observed.amount) + (date(observed.date) ? ' · ' + date(observed.date) : ''), est(observed.trust, v)) + '</dl>'
          : (showBillSchedule(bill) && entry?.amountBasis === 'schedule' && headAmount !== null ? plain('Planned') : '')
          + `<div class="stack-sheet-big stack-n${headAmount === null ? '' : est(headlineTrust, v)}">${amountHtml(headAmount)}</div>`)
      + (pending && !paid && headAmount === null && num(bill.planned) ? plain('Planned ' + money(bill.planned)) : '')
      + (!paid && v.role === 'active' && !v.capturedClose && bill.paymentConflict
        ? plain(billConflictText(bill.paymentConflict))
        : '') // CORE1-r4 R30 (M1): no "Payment not observed" or "Payment pending" sentence
      + ''
      + (partial ? dates + plain(payer)
        : (savedMortgage ? paid && bill.savedBillPaymentProven === true
          : paidAtFirstEvidence(bill) || (paid && (v.capturedClose || entry?.paidConfirmed === true))) ? CHECK + (kicker === 'Mortgage' ? nextMortgage(bill) : '')
        : paid ? '' : dates + plain(payer))
      + (paidAtFirstEvidence(bill) && !v.capturedClose && num(bill.actual) && bill.actual > 0
          && num(headAmount) && bill.actual !== headAmount
        ? '<dl>' + row('Charge', txMoney(bill.actual)) + '</dl>' : '')
      // CORE1-r4 R10b (L3, owner decision): the bill's payment list newest first; one day keeps its order.
      + (history.length ? '<ul class="stack-sheet-hist">' + history.map((e, i) => ({ e, i, d: String(historyDay(e) || '') }))
        .sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : a.i - b.i)).map(entry => entry.e).map(e => {
        const ePaid = e.paidState === 'paid', amount = shownAmount(e, ePaid);
        return '<li>' + `<span class="stack-sheet-txd">${esc(date(historyDay(e)))}</span>`
          + `<span class="stack-sheet-txa stack-n${amount === null ? '' : est(e.trust, v)}">${amountHtml(amount)}</span>`
          + `<span class="stack-sheet-histck">${ePaid && e.paidConfirmed === true ? CHECK : ''}</span></li>`;
      }).join('') + '</ul>' : '');
  }

  // Goal: the planned cost Forecast publishes for the item (fundingBasis, #2249). An item with no tagged spending has no spend to
  // shrink its need, so its goal is the one its card row carries. A tagged item with no published planned cost has no goal
  // here: a dash, never the remaining need (which falls as Spent rises) and never a figure the page works out.
  // A mixed group prints the page-only open-member Goal (goalDisplay, #2409), withheld when unknown; the shared fundingBasis is untouched.
  // CR1/SCR1: the known original goal shows even when fundingBasis is absent (withheld
  // tally, pending movement, completed goal): fall back to the item's already-published
  // original/completed planned cost. Dependent amounts (Funded/Remaining) keep withholds.
  function savingsGoal(item) {
    const original = item.commitmentCost?.originalCost;
    return item.goalDisplay ? item.goalDisplay.plannedCost
      : num(item.fundingBasis?.plannedCost) ? item.fundingBasis.plannedCost
      : original?.status === 'known' && num(original.amount) ? original.amount
      : num(item.completed?.plannedCost) ? item.completed.plannedCost
      : (ctx.data?.plan?.commitments || []).filter(entry => entry && (entry.id === item.key || entry.id === item.id
          || entry.id === String(item.key || '').replace(/^commitment:/, '')))
          .map(entry => entry.amount).find(num);
  }

  function spentGoalLabel(item, spend) {
    const goal = item.spentGoal?.plannedCost;
    if (item.goalDisplay?.sameRoster === false || spend?.status !== 'known' || spend.retainedAsOf
        || !num(goal) || !num(spend.amount)) return null;
    return spend.amount > goal ? 'Over goal' : 'Spent';
  }

  function savingsHtml(item, v) {
    const F = ctx.Forecast, overlay = ctx.data?.liveOverlay;
    const asOf = F?.budgetAsOf(ctx.data);
    // OD-062: Spent is the goal's tagged tally, the one figure its row and the assistant read too.
    const spendOf = row => F?.savingsLinkTarget?.displaySpend(row, asOf, overlay);
    const displayName = tx => {
      // A listed refund already carries the observer's bounded, display-only
      // shop name. If the name was withheld, do not guess from other text.
      if (tx.amount < 0 && typeof tx.refundName === 'string' && tx.refundName.trim()) return esc(tx.refundName.trim());
      const payee = tx.displayedPayee || tx.originalMerchant || '';
      const label = window.DisplayName ? window.DisplayName.purchaseHtml(tx, payee, esc) : esc(payee);
      // OD-089: a sorted pending purchase is an ordinary line, never marked Pending.
      return label;
    };
    // lead: the Goal and Funded rows, printed in the same list as Spent and Remaining (Goal, Funded, Spent, Remaining).
    // A withheld or unpublished figure is a dash, with no sentence beside it (#2005: no label and no descriptor).
    const spendHtml = (spend, funding, lead = '') => {
      const remainingUnknown = !!funding && !num(funding.remaining.amount);
      // An ordinary open goal (lead given) always prints all four slots; an unpublished one is a dash, never omitted or a zero.
      const remainingHtml = funding ? row('Remaining', remainingUnknown ? '\u2014' : txMoney(funding.remaining.amount))
        : lead ? row('Remaining', '\u2014') : '';
      const spentDash = `<div><dt>Spent</dt><dd class="stack-n">${DASH}</dd></div>`;
      const breakdown = spend?.breakdown;
      const splitHtml = breakdown ? row('From savings', num(breakdown.fromSavings) ? txMoney(breakdown.fromSavings) : '\u2014')
        + row('Paid by us', num(breakdown.paidByUs) ? txMoney(breakdown.paidByUs) : '\u2014') : '';
      if (spend?.status === 'withheld') return `<dl>${lead}${spentDash}${splitHtml}${remainingHtml}</dl>`;
      if (spend?.status !== 'known') return lead ? `<dl>${lead}${spentDash}${remainingHtml}</dl>` : '';
      const spent = txMoney(spend.amount);
      const total = spend.retainedAsOf ? `${spent} · as of ${date(spend.retainedAsOf)}` : spent;
      const overspend = funding?.overspend?.amount;
      const over = num(overspend) && overspend > 0 ? plain(`${txMoney(overspend)} over the funded amount`) : '';
      // A pending refund has not settled and is not counted, so it is not listed either.
      const lines = (spend.recon || []).filter(r => !(r && r.pending === true && num(r.amount) && r.amount < 0));
      return '<dl>' + lead + row('Spent', total) + splitHtml + remainingHtml + '</dl>' + over + transactionList(lines, displayName);
    };
    const cost = item.commitmentCost;
    const linkedPaid = cost.paid?.status === 'known' && cost.observedLinked?.amount === cost.paid.amount;
    const over = linkedPaid && cost.overspend?.status === 'known' ? cost.overspend.amount : null;
    const savings = v.stackSummary.savingsAtBalance || v.stackSummary.savingsOnDueDay || v.stackSummary.savings;
    // Completion is its own published fact. The open-item funding basis no
    // longer applies, and the sheet never infers the amount from today's pot.
    const completion = item.completed;
    const funds = completion ? completion.funded
      : item.itemFunding ? item.itemFunding.funded.amount : savings.items.find(entry => entry.id === item.key)?.saved;
    const sheetFunding = completion ? { ...item.itemFunding, remaining: { amount: completion.remaining } } : item.itemFunding;
    const fundedRow = row('Funded', num(funds) ? txMoney(funds) : completion || item.itemFunding ? '\u2014' : null);
    const planned = cost.originalCost?.status === 'known' ? cost.originalCost.amount : null;
    const goal = savingsGoal(item) ?? (item.goalDisplay ? null : savings.items.find(entry => entry.id === item.key)?.needed);
    const goalRow = row('Goal', num(goal) ? txMoney(goal) : '\u2014');
    const spend = spendOf(item);
    const members = spend?.status === 'known' ? '' : item.memberDetails.map(member =>
      `<h4>${esc(member.label)}</h4>${spendHtml(spendOf(member))}`).join('');
    const paid = item.ownerPaid || item.linkedPaid;
    return head('Savings', item.label, dueText(item))
      + (savings.balanceDates ? plain('From bank balance · ' + savings.balanceDates.map(date).join(' / ')) : '')
      + (paid ? '<dl>' + row('Paid', cost.paid?.status === 'known' && num(cost.paid.amount) ? txMoney(cost.paid.amount) : completion ? '\u2014' : 'Amount not given')
        + row('Planned', num(planned) ? txMoney(planned) : null) + '</dl>'
        + (over > 0 ? plain(`${txMoney(over)} over the ${num(planned) ? txMoney(planned) + ' ' : ''}planned cost`) : '')
        : '')
      + (spentGoalLabel(item, spend) === 'Over goal' || (item.showSpentOfGoal === true && !spend?.retainedAsOf
        && item.goalDisplay?.sameRoster !== false && num(goal) && num(spend?.amount) && spend.amount > goal)
        ? plain('Over goal') : '')
      + spendHtml(spend, sheetFunding, paid ? completion ? fundedRow : '' : goalRow + fundedRow)
      + members;
  }

  // The row line of a savings item with tagged spending, from the very figures savingsHtml prints for Funded and Spent (the
  // same itemFunding and displaySpend, to the cent), so the row and its sheet cannot disagree (#2181). A proved zero is a figure.
  function savingsRowLine(item) {
    const F = ctx.Forecast, overlay = ctx.data?.liveOverlay;
    if (!item || item.ownerPaid || !item.itemFunding || !F?.savingsLinkTarget?.displaySpend) return null;
    const spend = F.savingsLinkTarget.displaySpend(item, F.budgetAsOf(ctx.data), overlay);
    if (spend?.status !== 'known' || !num(spend.amount) || spend.amount < 0) return null;
    const share = num(item.itemFunding.funded.amount) ? item.itemFunding.funded.amount : null;
    const funded = share == null ? '—' : txMoney(share);
    // A retained earlier Spent keeps the date the sheet prints for it ('· as of <date>'): the row never shows it as current.
    const asOf = spend.retainedAsOf ? ' · as of ' + date(spend.retainedAsOf) : '';
    return { funded, share, text: funded + ' saved · ' + txMoney(spend.amount) + ' spent' + asOf };
  }

  // #2248 (Dale, 2026-12-07): the two published figures a Funded item's row prints under its badge, from the very figures
  // savingsHtml prints for Funded and Spent (the same itemFunding and displaySpend), no arithmetic and no invented zero.
  // funding: the sheet's Funded (null where the sheet has a dash). spent: the ledger's published Spent, a published zero
  // included (a retained one too, as the sheet prints it), or null when it is withheld or unpublished. Null without tagged spending.
  function savingsRowFacts(item) {
    const F = ctx.Forecast, overlay = ctx.data?.liveOverlay;
    // An owner-closed goal (completed) has no funding but carries the same published Spent the sheet prints.
    const ownerDone = !!item && item.ownerPaid === true && !!item.completed;
    if (!item || (item.ownerPaid && !ownerDone) || (!item.itemFunding && !ownerDone) || !F?.savingsLinkTarget?.displaySpend) return null;
    const spend = F.savingsLinkTarget.displaySpend(item, F.budgetAsOf(ctx.data), overlay);
    const share = item.itemFunding && num(item.itemFunding.funded.amount) ? item.itemFunding.funded.amount : null;
    const known = spend?.status === 'known' && num(spend.amount) && spend.amount >= 0 ? spend.amount : null;
    // A retained earlier Spent is not the current one: it carries its date (the sheet's '· as of <date>') and is never
    // counted as current Spent, so the row cannot badge or print it as if it were today's.
    const retainedAsOf = known != null && spend.retainedAsOf ? spend.retainedAsOf : null;
    const spent = retainedAsOf ? null : known;
    // Forecast's one published 'funded of planned cost' fact (fundingBasis, #2249): the planned cost and whether funding covers it.
    // Absent means unknown, never unfunded. Passed through as published; the page does no arithmetic on it.
    const basis = item.fundingBasis && num(item.fundingBasis.plannedCost) && typeof item.fundingBasis.funded === 'boolean'
      ? item.fundingBasis : null;
    const goal = savingsGoal(item);
    return { funding: share, fundingText: share == null ? null : txMoney(share),
      spent, spentText: spent == null ? null : txMoney(spent),
      retainedAsOf, retainedText: retainedAsOf ? txMoney(known) + ' · as of ' + date(retainedAsOf) : null,
      retainedLine: retainedAsOf ? txMoney(known) + ' spent · as of ' + date(retainedAsOf) : null,
      basisFunded: basis ? basis.funded : null,
      exceedsGoal: !!basis && spent != null && spent > basis.plannedCost,
      plannedText: basis ? (item.goalDisplay ? (num(item.goalDisplay.plannedCost) ? txMoney(item.goalDisplay.plannedCost) : null) : txMoney(basis.plannedCost)) : null,
      // #2515: the Goal the sheet prints for a goal that is wholly spent. Once its period has ended Forecast publishes no basis for it.
      spentOutText: spent != null && num(goal) && goal > 0 && spent >= goal ? txMoney(goal) : null,
      // The open Goal and the whole-group Spent are different rosters when a sibling left the Goal: the caption never pairs them.
      mixedRoster: !!(item.goalDisplay && item.goalDisplay.sameRoster === false),
      spentGoalLabel: basis ? spentGoalLabel(item, spend) : null,
      completedText: item.completed && num(item.completed.plannedCost) ? txMoney(item.completed.plannedCost) : null };
  }

  // A household budget category: spent of planned, and what is over as Forecast publishes it.
  function budgetHtml(item, v) {
    // Completed periods never borrow today's target from a rebuild.
    const targetPublished = !(v.role === 'lookback' || v.timelineRole === 'past' || v.lookback === true)
      || v.capturedClose?.source === 'period-history';
    const over = num(item.overspend) && item.overspend > 0;
    const t = window.StackBlocks.budgetTrust ? window.StackBlocks.budgetTrust(item) : {};
    // The shell's trust treatment for each figure (StackBlocks.estClass: now always ''): class tokens, trimmed for the class attribute.
    const spent = est(t.spent, v), planned = est(t.planned, v), rest = est(t.remaining, v);
    const spentClass = spent.trim(), plannedClass = planned.trim();
    // Spent and planned each carry their own treatment, side by side (never nested, so neither inherits the other's).
    // The headline carries Spent and the budget; the list below carries Over when over budget, never Left (manual 10.2).
    const groupNotices = !v?.capturedClose && Array.isArray(item.groupsToConfirm)
      ? item.groupsToConfirm.map(group => row('Transaction group · ' + date(group.date), '')).join('')
      : '';
    const figures = (item.targetMissing === true && !v?.capturedClose ? row('Budget target', 'Missing: set it in Lunch Money') : '')
      + (over ? row('Over', money(item.overspend), rest) : '');
    return head('Budget', item.label || '')
      + `<div class="stack-sheet-big stack-n"><span${spentClass ? ` class="${spentClass}"` : ''}>${num(item.spent) ? esc(pairMoney(item.spent, targetPublished ? item.planned : null)) : DASH}</span>`
      + `${targetPublished && num(item.planned) ? `<i${plannedClass ? ` class="${plannedClass}"` : ''}> / ${esc(pairMoney(item.planned, item.spent))}</i>` : ''}</div>`
      // SEAM1-r2 D5 (principle 10): a target never set says what to fix, where the household sets it.
      + (figures ? '<dl>' + figures + '</dl>' : '')
      + budgetTransactionsHtml(item, v)
      + (groupNotices ? '<dl data-stack-budget-group-status>' + groupNotices + '</dl>' : '');
  }

  // The transactions Forecast counted into a category's Spent: the row's recon[], less the pending copy of a posted
  // transaction (the same exclusion Spent makes). Listed only when Forecast says the rows reconcile to the published
  // Spent (reconMatchesSpent === true; absent or false: nothing, so a rounding case that cannot reconcile never
  // shows a list that disagrees with the figure) and Spent is proven for this exact period: not a saved close (its
  // recon is borrowed from today's recomputed row), nothing withheld, not a projected period. Otherwise nothing, with
  // no explanation. Newest first (display order of rows Forecast already assigned, not categorisation); name, date
  // and amount as published. A purchase is named by DisplayName: what was bought, else the ledger payee, else the bank text.
  function budgetTransactionsHtml(item, v) {
    if (!v || v.capturedClose || item.reconMatchesSpent !== true || item.withheldReason || item.projected === true) return '';
    return transactionList(item.recon, budgetName);
  }

  function budgetName(tx) {
    // Money back shows its signed amount and who sent it: the published payee, else the name kept for it.
    if (tx.amount < 0) return esc([tx.displayedPayee, tx.refundName].map(name => (typeof name === 'string' ? name.trim() : '')).find(Boolean) || '');
    const label = window.DisplayName.purchaseHtml(tx, '—', esc);
    return label;
  }

  // `name` gives a line's name as markup, escaped.
  function transactionList(recon, name) {
    const rows = (Array.isArray(recon) ? recon : [])
      .filter(r => r && typeof r === 'object' && num(r.amount)
        && !(r.pendingPostedDuplicate === true && r.pending === true && r.pendingAmountEstimated !== true))
      .map((r, i) => ({ r, i, d: typeof r.date === 'string' ? r.date : '' }))
      .sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : a.i - b.i));
    return rows.length ? '<ul class="stack-sheet-tx">' + rows.map(({ r }) => '<li>'
      + `<span class="stack-sheet-txd">${esc(date(r.date))}</span>`
      + `<span class="stack-sheet-txl">${name(r)}</span>`
      + `<span class="stack-sheet-txa stack-n">${esc(txMoney(r.amount))}${r.fromPay === true ? '*' : ''}</span></li>`).join('') + '</ul>' : '';
  }

  // A credit line, from the credit block's reading of Forecast.stackCreditLines.
  function cardHtml(line) {
    const credit = window.StackCredit;
    return credit && typeof credit.sheetHtml === 'function'
      ? credit.sheetHtml(line, { head: (kicker, title) => head(kicker, title, view() ? minimumDue(line, view()) : ''), row, money, txMoney, date, esc }, typeof credit.view === 'function' ? credit.view(ctx) : null) : '';
  }

  function find(key) {
    const v = view();
    const at = key.indexOf(':');
    const kind = key.slice(0, at), id = key.slice(at + 1);
    if (!v) return null;
    if (kind === 'bill' || kind === 'mortgage') {
      const bill = (Array.isArray(v.bills) ? v.bills : []).find(b => b && `${b.id}@${b.date}` === id);
      return bill ? { kind, html: billHtml(bill, kind === 'mortgage' ? 'Mortgage' : 'Bill', v) } : null;
    }
    if (kind === 'budget') {
      const list = v.stackSummary?.budgetRows || v.householdBudget;
      const item = (Array.isArray(list) ? list : []).find(b => b && b.id === id);
      return item ? { kind, html: budgetHtml(item, v) } : null;
    }
    if (kind === 'savings') {
      const item = (v.stackSummary?.savingsAtBalance || v.stackSummary?.savingsOnDueDay || v.stackSummary?.savings)?.details?.find(row => row.key === id);
      return item ? { kind, html: savingsHtml(item, v) } : null;
    }
    if (kind === 'card') {
      const line = window.StackCredit && typeof window.StackCredit.line === 'function' ? window.StackCredit.line(ctx, id) : null;
      return line ? { kind, html: cardHtml(line) } : null;
    }
    return null;
  }

  // While a sheet is open the page behind it must not scroll (iOS Safari scrolls the body through overflow:hidden). The
  // lock is position:fixed on the body at top:-scrollY (stack-sheet.css, html.stack-sheet-open), and the position is
  // restored on close. Every way a sheet goes away (close, Escape, a re-render) goes through unlock().
  let lockY = null;
  function lock() {
    if (lockY !== null) return;
    const root = document.documentElement;
    lockY = window.pageYOffset || root.scrollTop || 0;
    root.style.setProperty('--stack-lock-top', '-' + lockY + 'px');
    root.classList.add('stack-sheet-open');
  }
  function unlock() {
    if (lockY === null) return;
    const root = document.documentElement, y = lockY;
    lockY = null;
    root.classList.remove('stack-sheet-open');
    root.style.removeProperty('--stack-lock-top');
    try { window.scrollTo({ top: y, left: 0, behavior: 'instant' }); } catch (e) { window.scrollTo(0, y); }
  }

  function open(key, from) {
    const item = container && find(key);
    if (!item || !item.html) return;
    openKey = key;
    openPeriod = ctx.selectedPeriodKey;
    lastRow = from || null;
    lock();
    draw(item, true);
  }
  function draw(item, focusClose) {
    container.innerHTML = `<div class="stack-sheet-scrim" data-stack-sheet-scrim><div class="stack-sheet" data-kind="${esc(item.kind)}"`
      + ` role="dialog" aria-modal="true" aria-labelledby="stack-sheet-title">${item.html}</div></div>`;
    if (focusClose) container.querySelector('[data-stack-sheet-close]')?.focus();
  }
  function close(restoreFocus = true) {
    const row = lastRow;
    openKey = openPeriod = lastRow = null;
    try {
      if (container?.firstChild) container.innerHTML = '';
    } finally {
      unlock();
    }
    if (restoreFocus && row?.isConnected) row.focus({ preventScroll: true });
  }

  // A finger that pulls the sheet down closes it: from its grip and head at any time, from anywhere else while the sheet stands at
  // its top (further down the finger scrolls the list). The sheet follows the finger; let go early it goes back. With reduced
  // motion it still follows, and then closes or returns at once.
  const PULL_CLOSE = 90, PULL_FLICK = 0.5; // pixels, and pixels per millisecond
  let pull = null;
  const calm = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  function pullStart(event) {
    if (pull?.moving) settle(false);
    pull = null;
    const sheet = event.target?.closest?.('.stack-sheet'), finger = event.touches[0];
    if (!sheet || event.touches.length !== 1 || !container?.contains(sheet)) return;
    if (sheet.scrollTop <= 0 || event.target.closest('.stack-sheet-grab, .stack-sheet-head')) {
      pull = { sheet, x: finger.clientX, y: finger.clientY, by: 0, last: event.timeStamp, speed: 0, moving: false };
    }
  }
  function pullMove(event) {
    if (!pull) return;
    const finger = event.touches[0], dy = finger.clientY - pull.y, dx = finger.clientX - pull.x;
    if (event.touches.length !== 1 || !pull.sheet.isConnected) { settle(false); return; }
    // The first movement decides: up or sideways is the page's own scrolling, and stays so for this finger.
    if (!pull.moving) {
      if (dy <= 0 || dx > dy || dx < -dy || !event.cancelable) { pull = null; return; }
      pull.moving = true;
      pull.sheet.style.transition = 'none';
    }
    event.preventDefault();
    const by = dy > 0 ? dy : 0, ms = event.timeStamp - pull.last;
    if (ms > 0) pull.speed = (by - pull.by) / ms;
    pull.by = by; pull.last = event.timeStamp;
    pull.sheet.style.transform = by ? `translateY(${by}px)` : '';
  }
  function settle(mayClose, at) {
    const { sheet, by, speed, last, moving } = pull;
    pull = null;
    if (!moving) return;
    const leaves = mayClose && (by > PULL_CLOSE || (by > 24 && speed > PULL_FLICK && at - last < 80));
    const done = () => { if (leaves && sheet.isConnected) close(); };
    if (!sheet.isConnected) return;
    sheet.style.transition = '';
    if (calm() || typeof sheet.animate !== 'function') { sheet.style.transform = ''; done(); return; }
    const from = `translateY(${by}px)`;
    sheet.style.transform = leaves ? 'translateY(100%)' : '';
    const run = sheet.animate([{ transform: from }, { transform: leaves ? 'translateY(100%)' : 'none' }], { duration: leaves ? 170 : 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
    run.onfinish = done;
    if (leaves) setTimeout(done, 260); // a phone that drops the animation still closes
  }

  let wired = false;
  function wire() {
    if (wired) return;
    wired = true;
    document.addEventListener('touchstart', pullStart, { passive: true });
    document.addEventListener('touchmove', pullMove, { passive: false }); // it holds the page only while a sheet is pulled
    document.addEventListener('touchend', event => { if (pull) settle(true, event.timeStamp); });
    document.addEventListener('touchcancel', () => { if (pull) settle(false); });
    document.addEventListener('click', event => {
      const target = event.target;
      if (!target || !target.closest) return;
      if (container && container.firstChild && (target.closest('[data-stack-sheet-close]')
        || target === container.querySelector('[data-stack-sheet-scrim]'))) { close(); return; }
      if (target.closest('[data-stack-turn]')) return; // the amounts turn (stack-shell.js), the row stays closed
      const rowEl = target.closest('[data-stack-sheet]');
      const root = document.getElementById('stack-root');
      if (rowEl && root && root.contains(rowEl)) open(rowEl.getAttribute('data-stack-sheet'), rowEl);
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') { close(); return; }
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || !container?.firstChild) return;
      const dialog = container.querySelector('[role="dialog"]');
      if (!dialog) return;
      const stops = Array.from(dialog.querySelectorAll(
        'button, a[href], input, select, textarea, summary, [tabindex]'
      )).filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]')
        && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
      if (!stops.length) return;
      const first = stops[0], last = stops[stops.length - 1];
      if (!stops.includes(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    });
  }

  // For tests and for keyboard openers: the sheet's markup for one item of a ctx, or null.
  // billHeadline: what this bill row's sheet headline shows ({ amount, trust }, amount null for the dash), for the Bills
  // card's choice of where a row's estimate is marked. The same rule the sheet draws by; never a second matcher.
  window.StackSheet = { html: (context, key) => { const saved = ctx; ctx = context; const item = find(key); ctx = saved; return item ? item.html : null; },
    savingsRowLine: (context, item) => { const saved = ctx; ctx = context; try { return savingsRowLine(item); } finally { ctx = saved; } },
    savingsRowFacts: (context, item) => { const saved = ctx; ctx = context; try { return savingsRowFacts(item); } finally { ctx = saved; } },
    dueText,
    partialBillAmounts,
    close: () => close(false),
    billHeadline: (context, bill) => {
      if (!bill || typeof bill !== 'object' || bill.id == null) return null;
      const saved = ctx; ctx = context;
      try { const h = billHeadline(bill); return { amount: h.amount, trust: h.trust ?? null }; } finally { ctx = saved; }
    } };

  window.StackBlocks.register('sheet', (el, context) => {
    container = el;
    ctx = context;
    const item = openKey && openPeriod === ctx.selectedPeriodKey ? find(openKey) : null;
    if (item?.html) {
      const focusInside = container.contains(document.activeElement);
      lastRow = document.querySelector(`#stack-root [data-stack-sheet="${CSS.escape(openKey)}"]`);
      draw(item, focusInside);
    } else {
      close(false);
    }
    wire();
  });
})();
