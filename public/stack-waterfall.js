'use strict';
/* Stack page, waterfall block (B2; behind ?view=stack).
 *
 * The selected pay period's waterfall, copied from Forecast's publication:
 *
 *     Dale's income + Amanda's income + Other income = Total income
 *     − Bills − Budget − Mortgage − Credit − Savings items
 *     = Surplus after deductions (or Deficit after deductions)
 *
 * Every amount is read from one named published value and printed as is
 * (L-001): no sum, difference or allocation of money happens here. The Total
 * is stackSummary.income.total, the Surplus is stackSummary.surplus.amount and
 * current Credit shows the published paid/spent pair, never added up on the
 * page. A value Forecast did not publish prints nothing for its row (F8),
 * never $0, so a saved close's withheld lines show a dash.
 *
 * Sources, per row (see LINE_SOURCES):
 *   income lines   stackSummary.income.{dale,amanda,other,total}.amount
 *   Bills          stackSummary.bills.other
 *   Budget         stackSummary.surplus.terms.household — the Household budget hold with the
 *                  held posted cash no category claims folded into it (OD-095); when the surplus
 *                  itself is withheld for an unrelated gap but both Budget inputs are published,
 *                  the line reads the same folded figure from stackSummary.surplus.budgetReserve;
 *                  otherwise (a saved close, an unknown residual) it reads budgetHold itself,
 *                  the hold the surplus deducts
 *   Mortgage       stackSummary.bills.mortgage
 *   Credit         The actual Forecast deduction. Its dropdown shows cards
 *                  still owing, using paid back / spent, or a due minimum.
 *   Savings items  stackSummary.surplus.terms.savingsItemSpending, when published and nonzero
 *   Surplus        stackSummary.surplus.amount
 *
 * Registered with the Stack shell as StackBlocks.register('waterfall', render),
 * render(container, ctx) with ctx = { data, plan, recommendation,
 * selectedPeriodKey, Forecast }. Pure apart from writing container.innerHTML
 * and one click listener for the Credit toggle. Its styles are its own file,
 * public/stack-waterfall.css (linked by the shell). */
(function init(root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root && root.StackBlocks && typeof root.StackBlocks.register === 'function') root.StackBlocks.register('waterfall', api.render);
  if (root) root.StackWaterfall = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function buildApi() {
  const escape = value => String(value == null ? '' : value).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isAmount = v => typeof v === 'number' && Number.isFinite(v);
  const money = (value, options) => globalThis.StackBlocks.money(value, options);
  // Every amount of this block, whole dollars (owner, Dale, 2026-12-29: "clean up the view and get rid of the cents"). The
  // published figure keeps its cents. The rounded lines can miss the rounded Surplus by a dollar; no line is adjusted to fit.
  const exactMoney = (value, signed) => money(value, { signed });
  // A single dated payment or purchase, to compare with the bank: to the cent.
  const bankMoney = value => money(value, { cents: true });
  // SEAM1-r6 (TL ruling 2): the one shared Credit pair format (StackBlocks.pairMoney), whole dollars too, with cents only
  // where the two sides differ but round to the same dollar. The other side goes along with each side of a pair.
  const repaymentMoney = (v, beside) => globalThis.StackBlocks.pairMoney(v, beside);

  // The one place each printed row names its published source.
  const LINE_SOURCES = Object.freeze({
    dale: 'stackSummary.income.dale.amount',
    amanda: 'stackSummary.income.amanda.amount',
    other: 'stackSummary.income.other.amount',
    total: 'stackSummary.income.total.amount',
    bills: 'stackSummary.bills.other',
    budget: 'stackSummary.surplus.terms.household',
    mortgage: 'stackSummary.bills.mortgage',
    credit: 'stackSummary.surplus.terms.credit',
    savingsItem: 'stackSummary.surplus.terms.savingsItemSpending',
    surplus: 'stackSummary.surplus.amount',
  });
  // A period with no closing surplus formula publishes its supported Credit and Savings deductions apart (#1704).
  const DEDUCTION_SOURCES = Object.freeze({
    credit: 'stackSummary.surplus.deductions.credit',
    savingsItem: 'stackSummary.surplus.deductions.savingsItemSpending',
  });
  // The Budget line reads the surplus's household term when Forecast published it as a
  // figure; when the surplus itself is withheld but Forecast still published the folded
  // Budget figure (surplus.budgetReserve), it reads that; otherwise (a saved close, an
  // unknown residual) it reads the hold itself, as it always has.
  const BUDGET_RESERVE_SOURCE = 'stackSummary.surplus.budgetReserve';
  function minimumGapSource(view, key) {
    const part = key === 'bills' ? 'other' : key === 'mortgage' ? 'mortgage' : null;
    if (part && isAmount(view.stackSummary?.bills?.minimumGapDisplay?.[part]?.amount)) {
      return 'stackSummary.bills.minimumGapDisplay.' + part;
    }
    return null;
  }
  // A saved close whose rows today's plan can still sort: household bills and mortgage each have their own line.
  const savedSplit = view => isAmount(view.stackSummary?.bills?.atClose?.total) && isAmount(view.stackSummary.bills.atClose.mortgage);
  const lineSource = (view, key) => {
    if (view.role === 'active' && !view.capturedClose && view.stackSummary?.surplus?.planningEstimate) {
      if (key === 'surplus') return 'stackSummary.surplus.planningEstimate.amount';
      if (key === 'credit') return 'stackSummary.surplus.planningEstimate.credit';
      if (key === 'savingsItem') return 'stackSummary.surplus.planningEstimate.savings';
    }
    // CORE1-r4 R8 (Surplus b): while a payroll is overdue the Surplus counts verified deposits only; Total income
    // prints that same figure so the rows add up. Display only.
    if (key === 'total' && !view.capturedClose && view.stackSummary?.surplus?.incomeBasis === 'verified-only'
      && isAmount(view.stackSummary.surplus.terms?.income)) return 'stackSummary.surplus.terms.income';
    if (view.capturedClose && key === 'bills') return 'stackSummary.bills.atClose.' + (savedSplit(view) ? 'total' : 'assigned');
    if (view.capturedClose && key === 'mortgage' && savedSplit(view)) return 'stackSummary.bills.atClose.mortgage';
    const minimumGap = minimumGapSource(view, key);
    if (minimumGap) return minimumGap + '.amount';
    if (key === 'budget') {
      if (isAmount(readPath(view, LINE_SOURCES.budget))) return LINE_SOURCES.budget;
      if (isAmount(readPath(view, BUDGET_RESERVE_SOURCE))) return BUDGET_RESERVE_SOURCE;
      return 'budgetHold';
    }
    return view.stackSummary?.surplus?.deductions && DEDUCTION_SOURCES[key] || LINE_SOURCES[key];
  };
  // B5: the published trust of each row's figure, for the shell's one trust treatment (StackBlocks.estClass).
  const TRUST_SOURCES = Object.freeze({
    dale: 'stackSummary.income.dale.trust',
    amanda: 'stackSummary.income.amanda.trust',
    other: 'stackSummary.income.other.trust',
    total: 'stackSummary.income.total.trust',
    bills: 'stackSummary.bills.trust',
    budget: 'budgetHoldTrust',
    mortgage: 'stackSummary.bills.trust',
    credit: 'stackSummary.bills.trust',
    savingsItem: 'stackSummary.surplus.trust',
    surplus: 'stackSummary.surplus.trust',
  });
  const est = (view, path) => {
    const blocks = typeof globalThis !== 'undefined' ? globalThis.StackBlocks : null;
    return blocks && typeof blocks.estClass === 'function' ? blocks.estClass(readPath(view, path), view) : '';
  };
  const readPath = (view, path) => {
    let node = view;
    for (const key of path.split('.')) node = node && typeof node === 'object' ? node[key] : undefined;
    return node;
  };

  // The selected period: selectedPeriodKey is the period's start date
  // ('YYYY-MM-DD', lead ruling), matched on view.start only; with no key, the
  // active period, as the shell defaults.
  // Forecast's creditDisplayView adds the Credit pair to a finished or upcoming period, as the Credit card draws it.
  const drawn = v => (typeof ForecastCardPeriod !== 'undefined' && ForecastCardPeriod.creditDisplayView ? ForecastCardPeriod.creditDisplayView(v) : v);
  function selectedView(ctx) {
    const views = ctx && ctx.recommendation && Array.isArray(ctx.recommendation.payPeriodViews)
      ? ctx.recommendation.payPeriodViews.filter(v => v && typeof v === 'object') : [];
    const key = ctx ? ctx.selectedPeriodKey : null;
    if (key != null && key !== '') return drawn(views.find(v => v.start === key)) || null;
    return views.find(v => v.role === 'active') || views.find(v => v.timelineRole === 'current') || null;
  }
  // The Lunch Money name first (StackBlocks.cardName), else the plan's debt label, else the id.
  const cardLabel = (ctx, debtId) => {
    const debt = ctx && ctx.data && Array.isArray(ctx.data.debts) ? ctx.data.debts.find(d => d && d.id === debtId) : null;
    const own = debt && typeof debt.label === 'string' && debt.label.trim() ? debt.label.trim() : String(debtId);
    const blocks = typeof globalThis !== 'undefined' ? globalThis.StackBlocks : null;
    return blocks && typeof blocks.cardName === 'function' ? blocks.cardName(ctx && ctx.data, debtId, own) : own;
  };

  // The Credit line's trust is its breakdown's where Forecast publishes one (the targets), else the bills split's.
  // The Budget line read from the surplus's terms carries the surplus's trust (Balance After
  // Deductions' own, never stronger than the hold's); read from the folded reserve or the
  // hold itself it keeps the hold's.
  function trustSource(view, key) {
    const minimumGap = minimumGapSource(view, key);
    if (key === 'total' && !view.capturedClose && view.stackSummary?.surplus?.incomeBasis === 'verified-only'
      && isAmount(view.stackSummary.surplus.terms?.income)) return 'stackSummary.surplus.trust';
    if (view.capturedClose && (key === 'bills' || (key === 'mortgage' && savedSplit(view)))) return 'stackSummary.bills.atClose.trust';
    if (minimumGap) return minimumGap + '.trust';
    if (key === 'credit' && view.stackSummary?.creditBreakdown) return 'stackSummary.creditBreakdown.trust';
    if (key === 'budget' && isAmount(readPath(view, LINE_SOURCES.budget))) return 'stackSummary.surplus.trust';
    if (key === 'savingsItem' && view.stackSummary?.surplus?.deductions) return 'stackSummary.surplus.deductions.savingsItemSpendingTrust';
    return TRUST_SOURCES[key];
  }
  // The equation terms and the dated snapshot.
  function amountCell(view, key, { signed = false } = {}) {
    // A fixed internal path from the table above (the keys are literals in this file; a key not in it prints no source).
    const source = lineSource(view, key);
    const value = readPath(view, source);
    if (key === 'budget' && value === 0 && source === 'budgetHold'
        && (view.lookback || view.timelineRole === 'past') && !view.capturedClose
        && view.budgetProgress?.household?.actual?.trust === 'unavailable'
        && view.budgetProgress?.household?.planned?.amount == null) return DASH;
    return isAmount(value)
      ? `<span class="n${est(view, trustSource(view, key))}" data-source="${source}">${escape(exactMoney(value, signed))}</span>`
      : `<span class="n" data-source="${source}" data-unpublished="true"></span>`;
  }
  // The design's marks before a label: a letter tile for each income line, a colour swatch for each deduction that
  // has its own card. Decoration only (aria-hidden); the label text is unchanged.
  const MARKS = Object.freeze({
    dale: '<span class="wf-av" aria-hidden="true">D</span>',
    amanda: '<span class="wf-av" aria-hidden="true">A</span>',
    other: '<span class="wf-av" aria-hidden="true">$</span>',
    bills: '<span class="wf-av wf-sw" style="--wf-k:var(--stack-bills)" aria-hidden="true"></span>',
    budget: '<span class="wf-av wf-sw" style="--wf-k:var(--stack-budget)" aria-hidden="true"></span>',
    mortgage: '<span class="wf-av wf-sw" style="--wf-k:var(--stack-mort)" aria-hidden="true"></span>',
    credit: '<span class="wf-av wf-sw" style="--wf-k:var(--stack-cards)" aria-hidden="true"></span>',
  });
  // A mark is one of the constant strings above, chosen by a fixed internal row name; '' for any other name.
  const mark = name => MARKS[name] || '';
  const line = (op, label, cell, cls = '', row = '') =>
    `<li class="wf-line ${cls}" data-row="${row}"><span class="op" aria-hidden="true">${op}</span><span class="lab">${mark(row)}${escape(label)}</span>${cell}</li>`;

  // Other income opens like Credit to the receipts its published amount counts (stackSummary.income.other.items, built
  // by Forecast from the same rows and contributions). Display only: names and the item line print as escaped text,
  // a held receipt prints To confirm and a dash, never an amount it does not count. No items, a saved period or a
  // withheld detail leaves the plain line.
  function otherIncomeLine(view, cell, snapshot, state) {
    const items = snapshot ? null : view.stackSummary?.income?.other?.items;
    if (!Array.isArray(items) || !items.length) return line('+', 'Other income', cell('other'), '', 'other');
    const open = state && state.otherOpen === true;
    const base = 'stackSummary.income.other.items.';
    const rows = items.map((item, i) => {
      const when = typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date)
        ? dueFormat.format(new Date(item.date + 'T12:00:00Z')) : '';
      const name = [item.name, item.note].find(part => typeof part === 'string' && part.trim())?.trim()
        || 'Deposit';
      const shown = item.toConfirm === true || !isAmount(item.counted) ? DASH
        : `<span class="n" data-source="${base}${i}.counted">${escape(exactMoney(item.counted, false))}</span>`;
      return `<li class="wf-card wf-receipt" data-row="other-item"><span class="wf-name"${when && name === 'Deposit' ? ' title="' + escape(when) + '"' : ''}>${escape(name)}</span>`
        + `<span class="wf-card-figures">${shown}</span></li>`;
    }).join('');
    return `<li class="wf-line wf-credit wf-other ${open ? 'open' : ''}" data-row="other">
      <button type="button" class="wf-toggle" data-wf-toggle="other" aria-expanded="${open}">
        <span class="op" aria-hidden="true">+</span><span class="lab">${mark('other')}Other income</span>${cell('other')}</button>
      <ul class="wf-cards"${open ? '' : ' hidden'}>${rows}</ul></li>`;
  }

  // An unpublished amount the row still names: a dash, never $0, read by a screen reader as "not available".
  const DASH = '<span class="wf-dash" role="img" aria-label="not available">\u2014</span>';

  // The short month-and-day format the surplus rows use for their dates (the card rows print no date).
  const dueFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

  // The current dropdown includes settled cards as well as open ones.
  // A held deduction still has evidence the owner can inspect. Keep
  // payments sent separate from purchase progress and never add a total.
  function sentOnly(line) {
    return line?.cardActivityHold && !line.observedCharges && !line.independentPurchaseProgress
      && !(line.independentSpend && line.spent?.amount > 0) && isAmount(line.confirmedPaymentSent?.amount);
  }

  function heldPaymentRows(view) {
    const credit = view.stackSummary?.credit;
    if (view.role !== 'active' || view.capturedClose || !credit) return '';
    const held = credit.lines?.some(line => line?.cardActivityHold)
      && !isAmount(readPath(view, lineSource(view, 'credit')));
    // CR1 (PW3): unconfirmed-payment detail stays visible even when postedSent is
    // suppressed; visibility never depends on the postedSent gate.
    if (!held && !credit.postedSent?.unassigned
      && !(credit.unconfirmedPayments || []).some(payment => isAmount(payment?.amount))) return '';
    const row = (name, detail, path, amount) =>
      `<li class="wf-card" data-row="payment-evidence"><span class="wf-name"><b>${escape(name)}</b><small>${escape(detail)}</small></span>`
      + `<span class="wf-amt wf-card-figures"><span class="n" data-source="${path}">${escape(repaymentMoney(amount))}</span></span></li>`;
    const sent = !held ? '' : credit.lines.map((line, i) => {
      if (!sentOnly(line)) return '';
      return row(line.label, 'Payment sent', 'stackSummary.credit.lines.' + i + '.confirmedPaymentSent.amount', line.confirmedPaymentSent.amount);
    }).join('');
    const unmatched = (credit.unconfirmedPayments || []).map((payment, i) => {
      if (!payment || !isAmount(payment.amount)) return '';
      const name = payment.amount < 0 ? 'Reversal' : 'Card payment'; // as the Credit card names it
      const day = new Date(payment.date + 'T12:00:00Z');
      return row(name, Number.isFinite(day.getTime()) ? dueFormat.format(day) : '',
        'stackSummary.credit.unconfirmedPayments.' + i + '.amount', payment.amount);
    }).join('');
    return sent + unmatched;
  }

  const NO_ACTIVITY = beside => '<span class="n" data-unpublished="true">' + escape(repaymentMoney(0, beside)) + '</span>';
  // CORE1-r4 R29 (C8): one side of Forecast's published row pair: the figure, or a dash for a null side.
  const ROW_SIDE = (v, beside) => (isAmount(v) ? '<span class="n">' + escape(repaymentMoney(v, beside)) + '</span>' : '<span data-unpublished="true">' + DASH + '</span>');
  function creditRows(ctx, view) {
    const lines = view.stackSummary?.credit?.lines;
    if (!Array.isArray(lines)) {
      const minimums = view.stackSummary?.bills?.cardMinimums;
      return Array.isArray(minimums) ? minimums.filter(item => item && item.amount !== 0).map(item =>
        `<li class="wf-card" data-row="card" data-debt-id="${escape(item.debtId)}"><span class="wf-name"><b>${escape(cardLabel(ctx, item.debtId))}</b></span>`
        + `<span class="wf-amt wf-card-figures"><span class="wf-card-ratio">${NO_ACTIVITY(item.amount)} <i aria-hidden="true"> / </i> ${isAmount(item.amount) ? ROW_SIDE(item.amount, 0) : NO_ACTIVITY()}</span></span></li>`).join('') : '';
    }
    return lines.map((line, index) => {
      if (!line) return '';
      // CORE1-r4 R29 (C8, TL prevention (a)): a current-period line prints Forecast's one row pair, as the Credit stack does, for
      // every card the stack lists, in its order and under its name: no "Minimum", no other word.
      if (line.creditRow) {
        const b = typeof globalThis !== 'undefined' ? globalThis.StackBlocks : null;
        const name = b && typeof b.cardName === 'function' ? b.cardName(ctx && ctx.data, line.id, line.label) : (line.label || cardLabel(ctx, line.id));
        return `<li class="wf-card" data-row="card" data-debt-id="${escape(line.id)}"><span class="wf-name"><b>${escape(name)}</b></span>`
          + `<span class="wf-amt wf-card-figures"><span class="wf-card-ratio">${ROW_SIDE(line.creditRow.paid, line.creditRow.total)} <i aria-hidden="true"> / </i> ${ROW_SIDE(line.creditRow.total, line.creditRow.paid)}</span></span></li>`;
      }
      const spent = line.observedCharges?.amount ?? line.spent?.amount;
      const openMinimum = line.minimumCovered?.value !== true && (line.minimum?.amount > 0
        || line.minimum?.reasons?.includes('minimum-amount-unqualified'));
      const progress = spent > 0 && line.id !== 'heloc' && (line.currentPurchaseRemainder?.amount !== 0 || (!openMinimum && !!line.paymentAboveSpending));
      const current = view.role === 'active' && !view.capturedClose;
      const showActivity = progress || (current && !openMinimum &&
        (isAmount(spent) || line.noFeed || line.currentPurchaseRepayment || line.id === 'heloc'));
      if (!showActivity && !openMinimum) return '';
      // The separate sent-only receipt already represents this held card.
      if (current && sentOnly(line)
          && !isAmount(readPath(view, lineSource(view, 'credit'))) && !openMinimum) return '';
      const path = 'stackSummary.credit.lines.' + index;
      const figure = (field, other) => {
        const value = line[field]?.amount, beside = line[other]?.amount;
        // CORE1-r4 R18 (N2, owner amendment 3.6): no known activity on this side prints $0 (still marked unpublished); a held card keeps its dash.
        if (!isAmount(value) && line.cardActivityHold === true) return `<span data-source="${path}.${field}.amount" data-unpublished="true">${DASH}</span>`;
        if (!isAmount(value)) return `<span class="n" data-source="${path}.${field}.amount" data-unpublished="true">${escape(repaymentMoney(0, beside))}</span>`;
        return `<span class="n${est(view, path + '.' + field + '.trust')}" data-source="${path}.${field}.amount">${escape(repaymentMoney(value, beside))}</span>`;
      };
      // CR1: confirmedPaymentSent is NEVER the paid-back figure on this row either; the
      // row keeps the pair (paid dash when allocation is unconfirmed, proved charges due).
      const purchase = showActivity && line.id !== 'heloc';
      // SEAM1-r4 (Manual p.5, p.17; TL3): the same displayed payment as the Credit row.
      // CORE1-r4 R5 (RC1-RC5): the field the Credit row prints (Forecast's creditDisplay keys), so this line reads as the row.
      const paidField = purchase ? (line.creditDisplay?.paid || (line.confirmedPaymentTotal ? 'confirmedPaymentTotal'
        : line.paymentAboveSpending ? 'paymentAboveSpending' : 'currentPurchaseRepayment')) : 'minimumPaid';
      // CR1/SCR1 HELOC: a proved-$0 target (supported trust, no reasons) is the $0 minimum
      // divisor when line.minimum is the no-minimum-due null; a missing minimum stays a dash.
      const helocProvedZero = line.id === 'heloc' && !isAmount(line.minimum?.amount) && line.target?.amount === 0
        && ['calculated', 'verified', 'estimated'].includes(line.target?.trust) && !(line.target?.reasons || []).length;
      const dueField = line.observedCharges ? 'observedCharges'
        : purchase ? (line.creditDisplay?.spent === 'displaySpent' ? 'displaySpent' : 'spent') : helocProvedZero ? 'target' : 'minimum';
      const paid = figure(paidField, dueField), due = figure(dueField, paidField);
      // CR1/SCR2: the same card name as the Credit stack (StackBlocks.cardName ledger name,
      // else Forecast's label) so the Income dropdown and the Credit card read identically.
      const blocks = typeof globalThis !== 'undefined' ? globalThis.StackBlocks : null;
      const label = blocks && typeof blocks.cardName === 'function'
        ? blocks.cardName(ctx && ctx.data, line.id, line.label) : (line.label || cardLabel(ctx, line.id));
      return `<li class="wf-card" data-row="card" data-debt-id="${escape(line.id)}"><span class="wf-name"><b>${escape(label)}</b>${showActivity ? '' : '<small>Minimum</small>'}</span>`
        + `<span class="wf-amt wf-card-figures"><span class="wf-card-ratio">${paid} <i aria-hidden="true"> / </i> ${due}</span></span></li>`;
    }).join('');
  }

  // The waterfall's Mortgage line opens the mortgage sheet (owner, Dale, 2026-11-20: no Mortgage card; the line stays
  // as in the approved design and keeps the payment reachable). Its key is the selected period's mortgage row, as
  // Forecast publishes it in view.bills (debtId or id 'mortgage', with a paid state that is not 'carried'): the same
  // row, read the same way, as the card row it replaces. No row, no tap: the line stays plain.
  function mortgageSheetKey(view) {
    const row = (Array.isArray(view.bills) ? view.bills : []).find(r => r && (r.debtId === 'mortgage' || r.id === 'mortgage')
      && r.paidState && r.paidState !== 'carried');
    return row && row.id != null && row.date != null ? `mortgage:${row.id}@${row.date}` : null;
  }

  function settlementFactsHtml(facts) {
    const price = amount => escape(exactMoney(amount)), exact = amount => escape(bankMoney(amount));
    const date = day => '<time datetime="' + escape(day) + '">' + escape(day) + '</time>';
    // #2739: what was bought, else the payee, as in the category's own sheet.
    const purchaseName = tx => {
      const label = globalThis.DisplayName.purchaseHtml(tx, tx.payee, escape);
      return label;
    };
    const categories = facts.categories.length ? '<h3>Budget categories</h3>'
      + facts.categories.map(category => '<details data-settlement-independent-category><summary>'
        + escape(category.label) + (category.spent == null ? '' : ' · Spent ' + price(category.spent))
        + (category.planned == null ? '' : ' · Target ' + price(category.planned)) + '</summary>'
        // CORE1-r4 R10b (L3, owner decision): newest first; one day keeps its order.
        + category.transactions.map((tx, i) => ({ tx, i, d: String(tx && tx.date || '') }))
          .sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : a.i - b.i)).map(entry => entry.tx)
          .map(tx => '<p>' + date(tx.date) + ' ' + purchaseName(tx)
          + ' ' + exact(tx.amount) + '</p>').join('') + '</details>').join('') : '';
    return '<section class="stack-waterfall"><p>Settlement evidence unavailable.</p>'
      + '<p>Available items for ' + escape(globalThis.StackBlocks.rangeLabel(facts)) + '</p>'
      + facts.receipts.map(receipt => '<p data-settlement-independent-receipt>' + escape(receipt.label)
        + ' received ' + date(receipt.postedOn) + ': ' + exact(receipt.amount) + '</p>').join('')
      + categories + '</section>';
  }

  // The saved amounts and dates come directly from the closing record.
  // Only a later, qualified difference gets a disclosure.
  function originalClose(view) {
    const saved = view.closeStackSurplus, latest = view.stackSummary?.surplus;
    const revision = view.budgetRevision;
    const transfer = latest?.basis === 'posted-payday-transfer' && (saved?.basis === 'period-formula'
      || (saved?.basis === latest.basis && (saved.amount !== latest.amount || saved.asOf !== latest.asOf)));
    if (!view.capturedClose || (!revision && !transfer)) return '';
    const original = saved && isAmount(saved.amount) && /^\d{4}-\d{2}-\d{2}$/.test(saved.asOf)
      ? '<p>Surplus · ' + escape(saved.asOf) + '<strong>' + escape(exactMoney(saved.amount)) + '</strong></p>' : '';
    const budget = revision ? '<p>Budget spent<strong>' + escape(exactMoney(revision.originalBudget)) + '</strong></p>'
      + revision.rows.map(item => '<p>' + escape(item.label) + '<strong>' + escape(exactMoney(item.original)) + '</strong></p>').join('') : '';
    if (!original && !budget) return '';
    const update = revision ? '<p class="wf-asof" data-budget-updated>Budget updated '
      + escape(dueFormat.format(new Date(revision.asOf + 'T12:00:00Z'))) + '</p>' : '';
    return update + '<details class="wf-original" data-original-close><summary>Original close</summary>'
      + original + budget + '</details>';
  }

  function html(ctx, state) {
    if (ctx?.settlementFacts) return settlementFactsHtml(ctx.settlementFacts);
    const selected = selectedView(ctx);
    if (!selected) return '<section class="stack-waterfall" data-block="waterfall" data-unpublished="true"></section>';
    const surplus = selected.stackSummary && selected.stackSummary.surplus;
    const estimate = selected.role === 'active' && !selected.capturedClose && surplus?.planningEstimate;
    const amount = estimate && isAmount(estimate.amount) ? estimate.amount
      : surplus && isAmount(surplus.amount) ? surplus.amount : null;
    const recorded = surplus?.recordedBalance;
    let priorBalance = '';
    if (amount === null && selected.lookback && !selected.capturedClose && isAmount(recorded?.amount)
        && globalThis.StackBlocks.isEstimated(recorded.trust) && /^\d{4}-\d{2}-\d{2}$/.test(recorded.asOf)) {
      const date = dueFormat.format(new Date(recorded.asOf + 'T12:00:00Z'));
      priorBalance = `<div class="wf-slab" data-row="recorded-balance"><div class="sl">Balance after deductions</div>
  <span class="n" data-source="stackSummary.surplus.recordedBalance.amount">${escape(exactMoney(recorded.amount))}</span>
  <span class="wf-asof">As of ${escape(date)}</span></div>`;
    }
    // A last recorded snapshot is the period's one figure. Today's rebuild never sits beside it: every row reads a dash, so
    // nothing printed for that period adds up to something else (CLAUDE.md: a contradiction between two figures is a stop).
    const snapshot = amount !== null && surplus.basis === 'last-recorded-snapshot';
    const view = snapshot ? { start: selected.start, stackSummary: { surplus: { ...surplus, deductions: undefined } } } : selected;
    const cell = key => {
      const missing = (view.capturedClose || key === 'credit') && !isAmount(readPath(view, lineSource(view, key)));
      return amountCell(view, key) + (snapshot || missing ? DASH : '');
    };
    const budgetToConfirm = !snapshot && view.budgetHold == null && !isAmount(surplus?.budgetReserve)
      && view.budgetHoldStatus === 'to-confirm';
    const plan = budgetToConfirm && view.role === 'active' && !view.capturedClose
      && view.budgetProgress?.household?.planned;
    const planned = isAmount(plan?.amount) && plan.completeness === 'complete';
    const estimatedBudget = planned && view.stackSummary?.budgetEstimate;
    const budgetCell = isAmount(estimatedBudget?.amount)
      ? '<span class="n" data-source="stackSummary.budgetEstimate.amount">' + escape(exactMoney(estimatedBudget.amount)) + '</span>'
      : planned
      ? '<span class="n" data-source="budgetProgress.household.planned.amount">' + escape(exactMoney(plan.amount)) + '</span>'
      // SEAM1 (Amendment 3.1-1): an open Budget reserve reads as a dash, never an empty line.
      : cell('budget') + (!snapshot && view.role === 'active' && !view.capturedClose && !isAmount(readPath(view, lineSource(view, 'budget'))) ? DASH : '');
    // A label chosen by the published sign; no figure is derived from it.
    // Closing status belongs to the saved period, independent of any
    // recorded amount's trust or an observed transfer.
    const closeState = view.capturedClose?.closingState;
    // CORE1-r4 R30 (M1, words only): no close-status words ("Provisional close", "Close status unknown"); the saved figures stay.
    const statusNote = '';
    const deficit = amount !== null && exactMoney(amount).startsWith('\u2212'); // as it is printed: $0 is no deficit
    // CORE1-r4 R30 (M1): the slab is always named "Surplus after deductions"; the signed amount says whether it is negative.
    const word = 'Surplus after deductions';
    // A payday sweep is the amount that moved, not the sum of the lines above it, and says so.
    const swept = amount !== null && surplus.basis === 'posted-payday-transfer';
    const savedLoad = view.capturedClose && !savedSplit(view) && isAmount(view.stackSummary?.bills?.atClose?.assigned);
    const rows = snapshot || view.capturedClose ? '' : creditRows(ctx, view);
    const detail = !snapshot && !view.capturedClose && view.role === 'active' && view.stackSummary?.credit?.holdDetail;
    const cards = snapshot ? '' : rows + heldPaymentRows(view);
    // Close a previously open list when refresh removes its last entry.
    if (!cards && state.creditOpen) state.creditOpen = false;
    const open = state.creditOpen === true;
    const held = detail && !isAmount(readPath(view, lineSource(view, 'credit')));
    const activeCredit = !snapshot && !view.capturedClose && view.role === 'active' && view.stackSummary?.credit;
    const totals = activeCredit?.totals;
    const known = totals?.currentSubtotal;
    const single = held && view.stackSummary.credit.lines.filter(l => l?.independentSpend
      && l.spent?.amount > 0 && l.confirmedPaymentSent?.amount > 0);
    const sent = !known && single?.length === 1 ? single[0] : null;
    const observed = held && view.stackSummary.credit.observedPair;
    const subtotal = known?.spent?.amount > 0 && isAmount(known.repaid?.amount);
    // CR1: a "sent" amount is never the paid half of a displayed pair (dash instead);
    // the sent figure itself remains detail in the drawer/sheet, never the pair.
    const pair = subtotal ? [known.repaid.amount, known.spent.amount] : observed ? [null, observed.charged]
      : sent ? [null, sent.spent.amount] : null;
    const applied = totals?.currentRepaid?.amount;
    const usePaidBack = isAmount(applied) && isAmount(totals.currentPaidBack?.amount);
    const paid = usePaidBack ? totals.currentPaidBack.amount : applied;
    const spent = totals?.currentSpent?.amount;
    const unknownZero = spent === 0 && (totals.currentSpent.reasons?.includes('new-charges-unavailable')
      || view.stackSummary.credit.lines?.some(line => line && line.id !== 'heloc'
        && !(line.noFeed && !isAmount(line.spent?.amount)) && line.target?.amount === 0
        && line.target.reasons?.includes('new-charges-unavailable')));
    // Keep the known deduction when no supported activity pair exists.
    const currentPair = isAmount(paid) || (isAmount(spent) && !unknownZero);
    const totalFigure = (key, value, beside) => isAmount(value)
      ? '<span class="n" data-source="stackSummary.credit.totals.' + key + '.amount">' + escape(repaymentMoney(value, beside)) + '</span>' : DASH;
    const deduction = readPath(view, lineSource(view, 'credit'));
    const detailLabel = isAmount(deduction) ? 'Credit deduction: ' + escape(exactMoney(deduction)) : 'Credit deduction unavailable';
    // CORE1-r4 R27 (L5): the combined-only parent pair also carries the published deduction label.
    const description = currentPair || pair || activeCredit?.postedSent || isAmount(totals?.combinedRepaid?.amount)
      || isAmount(totals?.combinedSpent?.amount) ? ` title="${detailLabel}" aria-description="${detailLabel}"` : '';
    // CR1: this parent shows the same paid-back / spent pair as the Credit head. The
    // combined pair (per-side supported sums; qualified unassigned counted once in
    // combined paid) is used whenever an unassigned amount exists or the
    // whole-withhold pair is unavailable. postedSent never replaces the pair; the
    // unassigned amount is a breakdown note beside it, never added again.
    const unassignedAmount = isAmount(activeCredit?.unassignedConfirmed?.amount) && activeCredit.unassignedConfirmed.amount > 0
      ? activeCredit.unassignedConfirmed.amount
      : (isAmount(activeCredit?.postedSent?.unassigned) && activeCredit.postedSent.unassigned > 0 ? activeCredit.postedSent.unassigned : null);
    const combPaid = totals?.combinedRepaid?.amount;
    const combSpent = totals?.combinedSpent?.amount;
    const useCombined = (unassignedAmount != null && isAmount(combPaid))
      || (!currentPair && (isAmount(combPaid) || isAmount(combSpent)))
      // SEAM1-r4 (TL3): the Credit line sums the rows when a row shows a confirmed payment total.
      || (!isAmount(paid) && isAmount(combPaid) && totals?.combinedRepaid?.paymentTotals === true)
      // CORE1-r4 R8 (TL decision 2): a no-feed card's printed posted payment is in the combined paid side only.
      || (isAmount(combPaid) && totals?.combinedRepaid?.noFeedPaid === true);
    // CORE1-r4 R29 (C8, clarification 3): the Credit line is the sum of its rows (Forecast's rowTotals), nothing else, in the current
    // period and in a finished one, saved or not (ruling of 2026-12-21). An upcoming period keeps its planned deduction.
    const rowTotals = view.role === 'active' || view.role === 'lookback' ? view.stackSummary?.credit?.totals?.rowTotals : null;
    const displayAmount = rowTotals ? '<span class="wf-of">' + ROW_SIDE(rowTotals.paid, rowTotals.total) + ' / ' + ROW_SIDE(rowTotals.total, rowTotals.paid) + '</span>'
      : useCombined
      ? '<span class="wf-of">' + totalFigure('combinedRepaid', combPaid, combSpent)
        + ' / ' + totalFigure('combinedSpent', combSpent, combPaid)
        + ((totals?.combinedSpent?.partial || totals?.combinedRepaid?.partial) ? '<br><small>Subtotal</small>' : '')
        + (unassignedAmount != null && isAmount(combPaid) ? '<br><small>' + escape(repaymentMoney(unassignedAmount)) + ' unassigned</small>' : '')
        + '</span>'
      : currentPair
      ? '<span class="wf-of">' + totalFigure(usePaidBack ? 'currentPaidBack' : 'currentRepaid', paid, unknownZero ? null : spent)
        + ' / ' + totalFigure('currentSpent', unknownZero ? null : spent, paid) + '</span>'
        + (unassignedAmount != null && isAmount(combPaid) ? '<span class="wf-of"><br><small>' + escape(repaymentMoney(unassignedAmount)) + ' unassigned</small></span>' : '')
      : pair ? '<span class="wf-of"><span class="n">' + (pair[0] == null ? DASH : escape(repaymentMoney(pair[0], pair[1])))
      + ' / ' + escape(repaymentMoney(pair[1], pair[0])) + '</span><br><small>' + (subtotal ? 'Subtotal' : observed ? 'charges · subtotal' : 'subtotal') + '</small></span>'
      : cell('credit');
    const credit = `<li class="wf-line wf-credit ${open ? 'open' : ''}" data-row="credit">
      <button type="button" class="wf-toggle"${description} data-wf-toggle="credit" aria-expanded="${open}"${cards ? '' : ' disabled'}>
        <span class="op" aria-hidden="true">${(pair && !currentPair && !useCombined) ? "" : "−"}</span><span class="lab">${mark('credit')}Credit</span>${displayAmount}</button>
      <ul class="wf-cards"${open ? '' : ' hidden'}>${cards}</ul></li>`;
    const sheetKey = view.capturedClose ? null : mortgageSheetKey(view);
    const mortgage = sheetKey
      ? `<li class="wf-line wf-tap" data-row="mortgage"><button type="button" class="wf-toggle" data-stack-sheet="${escape(sheetKey)}">
        <span class="op" aria-hidden="true">−</span><span class="lab">${mark('mortgage')}Mortgage</span>${cell('mortgage')}</button></li>`
      : line('−', 'Mortgage', cell('mortgage'), '', 'mortgage');
    // A withheld surplus shows its name and a dash, no sentence (owner, 2026-11-20: no explanatory text on the page).
    const surplusToConfirm = !snapshot && amount === null && surplus && surplus.status === 'to-confirm';
    // SEAM1-r2 D5 (principle 10): a target never set is the household's to fix, so the dash carries a short status
    // naming the category, as "to confirm" does.
    const targetsMissing = !snapshot && amount === null && Array.isArray(surplus?.budgetTargetMissing)
      ? surplus.budgetTargetMissing.filter(label => typeof label === 'string' && label) : [];
    // CORE1-r4 R30 (M1): a withheld Surplus is its name and a dash; no "Budget target missing" sentence.
    const dash = amount === null ? DASH : '';
    // A last recorded snapshot says when it was recorded (Dale 2026-12-01); it is never presented as a close.
    const asOf = swept ? '<span class="wf-asof" data-source="stackSummary.surplus.asOf">Transferred '
      + escape(dueFormat.format(new Date(surplus.asOf + 'T12:00:00Z'))) + ': the amount moved to savings</span>'
      : amount !== null && surplus.basis === 'last-recorded-snapshot' && /^\d{4}-\d{2}-\d{2}$/.test(surplus.asOf || '')
      ? `<span class="wf-asof" data-source="stackSummary.surplus.asOf">As of ${escape(dueFormat.format(new Date(surplus.asOf + 'T12:00:00Z')))}</span>` : '';
    // Surplus subtracts linked savings-item spending, so the rows show it: its own line, the published term as is, only when
    // Forecast published it and it is not zero. A zero or absent term adds nothing, so the markup is exactly what it was.
    const itemTerm = readPath(view, lineSource(view, 'savingsItem'));
    const savingsItem = isAmount(itemTerm) && itemTerm !== 0
      ? `\n    ${line('−', 'Savings items', amountCell(view, 'savingsItem'), '', 'savings-item')}` : '';
    const payCell = key => cell(key);
    const hold = view.stackSummary?.income?.earlyDeposit;
    const incomeHold = hold?.status === 'to-confirm' ? `\n  <ul class="wf-math" aria-label="Planned income">
      ${hold.planned.map(({ date, amount }, i) => {
        const source = `stackSummary.income.earlyDeposit.planned.${i}`;
        const when = dueFormat.format(new Date(date + 'T12:00:00Z'));
        const planned = isAmount(amount)
          ? `<span class="n${est(view, source + '.trust')}" data-source="${source}.amount">${escape(money(amount))}</span>` : DASH;
        return line('', `Planned income · ${when}`, planned, '', 'income-plan-to-confirm');
      }).join('')}
    </ul>` : '';
    return `<section class="stack-waterfall" data-block="waterfall" data-period="${escape(view.start || '')}"${surplus && surplus.projected ? ' data-projected="true"' : ''}>${incomeHold}
  <ul class="wf-math">
    ${line('', 'Dale’s income', payCell('dale'), '', 'dale')}
    ${line('+', 'Amanda’s income', payCell('amanda'), '', 'amanda')}
    ${otherIncomeLine(view, cell, snapshot, state)}
    ${line('=', 'Total income', cell('total'), 'tot', 'total')}
    ${line('−', savedLoad ? 'Bills and debt payments' : 'Bills', cell('bills'), '', 'bills')}
    ${line(planned && !estimatedBudget ? '' : '−', 'Budget', budgetCell, '', 'budget')}
    ${savedLoad ? '' : mortgage + credit}${savingsItem}
  </ul>
  <div class="wf-slab${deficit ? ' neg' : ''}" data-row="surplus"><div class="sl">${swept ? '' : '<span aria-hidden="true">=</span> '}${word}</div>${amountCell(view, 'surplus', { signed: true })}${dash}${asOf}${statusNote}</div>${priorBalance}${originalClose(view)}
</section>`;
  }

  const savedDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '')
      ? dueFormat.format(new Date(value + 'T12:00:00Z')) : '';

  function savedBillRows(view, listed) {
    if (!view?.capturedClose || !Array.isArray(view.bills)) return '';
    return view.bills.filter(bill => bill && (!listed || listed.includes(bill.id + '@' + bill.date))).map(bill => {
      const carried = bill.status === 'carried' || bill.settlement === 'carried';
      // CORE1-r4 R30 (M1): no "payment not observed" on a saved bill row; a bill still to confirm prints its name, date and amount.
      const status = carried ? 'carried at close' : bill.status === 'to confirm' ? '' : bill.status;
      const face = bill.settlementBasis === 'schedule-trust-on-due' ? 'Settled by schedule' : status;
      const label = [globalThis.StackBlocks.billName(bill.label), savedDate(bill.date), face].filter(Boolean).join(' \u00b7 ');
      const amount = isAmount(bill.movement) && ['calculated', 'estimated'].includes(bill.displayAmountTrust)
        ? (bill.movement > 0 ? '+' : '') + money2(bill.movement) : 'Unavailable';
      // The existing bill-detail renderer can print the saved occurrence and
      // its payment state. The held observation cannot contribute evidence.
      return '<li>' + BillDetail.html(bill, null, { label, amount, status, saved: true }) + '</li>';
    }).join('');
  }

  // The held-plan close is a Forecast view of its own. Keep the archived
  // Balance After Deductions distinct from the timeline's Stack surplus.
  function savedCloseHtml(view, Forecast) {
    const dollars = value => isAmount(value) ? exactMoney(value) : 'Unavailable'; // the bills of the list keep their cents (savedBillRows)
    const known = (value, trust) => isAmount(value) && ['calculated', 'estimated'].includes(trust);
    const row = (label, value, attributes = '') => '<li class="wf-line"><span class="lab">'
      + escape(label) + '</span><span class="n"' + attributes + '>' + escape(value) + '</span></li>';
    const detail = (label, value, rows) => `<details class="wf-saved-detail">
      <summary class="wf-line"><span class="lab">${label}</span><span class="n">${escape(value)}</span></summary>
      <ul class="wf-math">${rows}</ul></details>`;
    const formatDate = savedDate;
    const close = view.capturedClose;
    // The household's day, right also on a phone with old time tables (app.js, #2562).
    const phoneDay = Forecast.financialDate(close.capturedAt);
    const captured = phoneDay && typeof householdDayOf === 'function' ? householdDayOf(close.capturedAt) : phoneDay;
    const note = close.planChangedSinceEarlierCapture
      ? 'Plan changed after this period’s earlier capture. Close captured ' + (captured || 'on an unknown date') + '.'
      : 'Shown as captured when this period closed (' + (captured || 'date unknown') + ').';
    // An archived transfer leaves no prediction terms. Its named closing
    // balance supplies this panel; the old prediction and Surplus stay saved.
    const transferBalance = view.predictedEndingBalanceTerms === null
      && typeof view.paydayTransferDate === 'string' && isAmount(view.balanceAfterDeductions);
    const amount = transferBalance ? view.balanceAfterDeductions
      : view.predictedEndingBalance ?? view.afterHouseholdBudget;
    const trust = known(amount, view.balanceAfterDeductionsTrust) ? view.balanceAfterDeductionsTrust : 'unavailable';
    const balance = trust === 'unavailable' ? '' : dollars(amount);

    const terms = view.predictedEndingBalanceTerms;
    const published = terms?.identity === 'balance-after-deductions' && terms.closes === true;
    const savedIncome = published ? terms.periodIncome : view.available;
    const term = (key, label, trust) => {
      const value = published ? terms[key] : null;
      const stamp = known(value, trust) ? trust : 'unavailable';
      return row(label, stamp === 'unavailable' ? 'Unavailable' : dollars(value),
        ` data-bad-term="${key}" data-bad-term-trust="${stamp}"`);
    };
    const deductionTerms = [
      ['savingsItemSpending', 'Savings item spending (linked purchases not paid from Savings)'],
      ['heldOutflowSpending', 'Not spending'],
      ['manualCardPaymentBeyondMinimum', 'Card payments beyond the minimum'],
    ];
    const resultRows = term('periodIncome', 'Period income', view.incomeTrust)
      + term('assignedBills', 'Assigned bills (incl. required debt minimums)', view.periodBillLoadTrust)
      + term('householdBudgetHold', 'Household (spending observed, incl. Other)', view.budgetHoldTrust)
      + deductionTerms.filter(([key]) => published && Object.hasOwn(terms, key))
        .map(([key, label]) => term(key, label, view.displayFigureTrust)).join('')
      + term('balanceAfterDeductions', 'Balance After Deductions', view.balanceAfterDeductionsTrust);

    const income = (view.income || []).map(receipt => {
      const value = receipt.status === 'received' ? Forecast.incomeReceivedAmount(receipt)
        : [receipt.actual, receipt.amount, receipt.planned].some(isAmount)
          ? Forecast.calendarIncomeContribution(receipt) : null;
      const label = [receipt.label, formatDate(receipt.date), receipt.status].filter(Boolean).join(' · ');
      const original = receipt.planned ?? receipt.amount;
      return row(label, isAmount(value) && value > 0 ? '+' + dollars(value) : dollars(value))
        + (receipt.status === 'received' && isAmount(original) ? row('Original plan', dollars(original)) : '');
    }).join('');
    const other = Object.hasOwn(view, 'otherIncome') ? view.otherIncome?.amount : 0;
    const incomeRows = !income && other === 0 ? '<li>No income in this period.</li>'
      : income + row('Other income', dollars(other), ' data-other-income-amount')
        + ''; // CORE1-r4 R30 (M1): no "Other income is not observed" sentence; the Other income row keeps its figure or dash.

    const bills = savedBillRows(view);
    const billRows = bills + (view.bills?.length && view.periodBillLoadTrust !== 'unavailable'
      ? [['Total bills this period', view.totalBillsThisPeriod], ['Paid bills this period', view.paidBills]]
        .filter(([, value]) => isAmount(value)).map(([label, value]) => row(label, dollars(value))).join('')
      : '');

    const categories = (view.householdBudget || []).map(category => {
      const fields = [['Planned', category.planned], ['Spent', category.spent], ['Remaining', category.remaining]];
      const figures = fields.filter(([, value]) => isAmount(value)).map(([label, value]) => row(label, dollars(value))).join('');
      return `<li data-budget-category="${escape(category.id)}"><strong>${escape(category.label)}</strong>
        ${isAmount(category.plannedWeekly) ? `<span>${escape(dollars(category.plannedWeekly))}/week</span>` : ''}
        <ul class="wf-math">${figures}</ul></li>`;
    }).join('');
    const afterBills = view.afterBills ?? view.afterRemainingBills;
    return `<section class="stack-waterfall" data-block="waterfall" data-period="${escape(view.start)}" data-saved-close>
      <p class="wf-asof" data-budget-captured-close${close.planChangedSinceEarlierCapture ? ' data-budget-captured-plan-changed' : ''}>${escape(note)}</p>
      <div class="wf-slab${balance.startsWith('\u2212') ? ' neg' : ''}" data-budget-period-result data-budget-result-trust="${trust}">
        <div class="sl">Balance After Deductions</div>
        ${balance ? '' : '<span class="wf-dash" role="img" aria-label="not available">—</span>'}<span class="n" data-budget-result-amount>${escape(balance)}</span>
      </div>
      ${view.openingKnown ? `<ul class="wf-math">${row('Opening balance · ' + formatDate(view.start), dollars(view.opening))}</ul>` : ''}
      ${known(savedIncome, view.incomeTrust) ? detail('Income', dollars(savedIncome), incomeRows)
        : `<ul class="wf-math">${row('Income', 'Unavailable')}</ul>`}
      <div data-payday-period-bills>${detail('Bills', known(view.periodBillLoad, view.periodBillLoadTrust) ? dollars(view.periodBillLoad) : 'Unavailable', billRows)}</div>
      <ul class="wf-math">${row('Balance after bills', known(afterBills, view.afterBillsTrust) ? dollars(afterBills) : 'Unavailable')}</ul>
      ${detail('Household budget', dollars(view.budgetHold), categories)}
      <ul class="wf-math">${row('Proposed savings', 'Unavailable')}</ul>
      ${detail('Balance After Deductions', balance || 'Unavailable', resultRows)}
    </section>`;
  }

  // The shell's block entry point.
  function render(container, ctx) {
    if (!container) return;
    if (ctx.savedBudgetClose) {
      container.innerHTML = savedCloseHtml(ctx.savedBudgetClose, ctx.Forecast);
      return;
    }
    const state = container.__stackWaterfall || (container.__stackWaterfall = { creditOpen: false });
    container.innerHTML = html(ctx, state);
    if (!state.listening && typeof container.addEventListener === 'function') {
      state.listening = true;
      container.addEventListener('click', event => {
        const target = event.target && typeof event.target.closest === 'function' ? event.target : null;
        const credit = target ? target.closest('[data-wf-toggle="credit"]') : null;
        const other = credit ? null : target ? target.closest('[data-wf-toggle="other"]') : null;
        const toggle = credit || other;
        if (!toggle || toggle.disabled) return;
        if (other) state.otherOpen = !state.otherOpen;
        else state.creditOpen = !state.creditOpen;
        render(container, state.ctx);
      });
    }
    state.ctx = ctx;
  }

  return { render, html, savedBillRows, selectedView, mortgageSheetKey, LINE_SOURCES };
});
