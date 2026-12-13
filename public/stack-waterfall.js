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
 * the Credit line is stackSummary.surplus.terms.credit, never added up on the
 * page. A value Forecast did not publish prints nothing for its row (F8),
 * never $0, so a saved close's withheld lines read blank.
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
 *   Credit         stackSummary.credit.totals.minimumsPaidCapped / stackSummary.credit.totals.minimumsDue:
 *                  the sum of the dropdown's rows (D3c, owner, 2026-12-03). Each dropdown row reads its card's
 *                  planned repayment (the period minimum) and the posted paying-side amount paid toward it,
 *                  capped at that minimum (the line's minimumPaid), from the selected period. The Surplus's own
 *                  Credit term is printed separately when it differs from the minimums due.
 *                  A view with no published minimums total (a close saved before D3c) keeps its saved
 *                  line: totals.paidBack over the Credit term.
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
  const exactMoney = (value, signed) => money(value, { signed, cents: true });
  // A repayment figure prints its cents whenever it is itself fractional: the ratio is the only paid
  // signal on the row, so a partial payment must never round to the planned figure ($24.63 paid of $25
  // planned printed "$25 / $25") and a fully paid sub-dollar minimum must never round to $0 ($0.37 paid
  // of $0.37 printed "$0 / $0.37"). A genuinely covered minimum keeps exact equality: two whole figures
  // print whole, two equal fractional figures print the same cents.
  const repaymentMoney = v => money(v, { cents: !Number.isInteger(v) });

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
  const lineSource = (view, key) => {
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
  function selectedView(ctx) {
    const views = ctx && ctx.recommendation && Array.isArray(ctx.recommendation.payPeriodViews)
      ? ctx.recommendation.payPeriodViews.filter(v => v && typeof v === 'object') : [];
    const key = ctx ? ctx.selectedPeriodKey : null;
    if (key != null && key !== '') return views.find(v => v.start === key) || null;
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
    if (minimumGap) return minimumGap + '.trust';
    if (key === 'credit' && view.stackSummary?.creditBreakdown) return 'stackSummary.creditBreakdown.trust';
    if (key === 'budget' && isAmount(readPath(view, LINE_SOURCES.budget))) return 'stackSummary.surplus.trust';
    if (key === 'savingsItem' && view.stackSummary?.surplus?.deductions) return 'stackSummary.surplus.deductions.savingsItemSpendingTrust';
    return TRUST_SOURCES[key];
  }
  // Print equation terms and the dated snapshot to the cent.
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
      const name = [item.name, item.note].filter(part => typeof part === 'string' && part).join(' \u00b7 ');
      const shown = item.toConfirm === true ? `<span class="wf-status">to confirm</span>${DASH}`
        : isAmount(item.counted) ? `<span class="n" data-source="${base}${i}.counted">${escape(exactMoney(item.counted, false))}</span>` : DASH;
      return `<li class="wf-card wf-receipt" data-row="other-item"><span class="wf-name">${escape(name)}${name && when ? ' \u00b7 ' : ''}${escape(when)}</span>`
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

  // The minimums due in the selected pay period, exactly Forecast's cardMinimums: a card with no minimum due in the
  // period has no row (owner, Dale, 2026-11-20).
  function creditRows(ctx, view) {
    const breakdown = view.stackSummary ? view.stackSummary.creditBreakdown : null;
    const lines = view.stackSummary?.credit?.lines;
    if (Array.isArray(breakdown?.rows) || Array.isArray(lines)) {
      const details = targetRows(ctx, view, breakdown?.rows || [], lines || []);
      if (details) return details;
    }
    const cards = view.stackSummary && view.stackSummary.bills ? view.stackSummary.bills.cardMinimums : null;
    if (!Array.isArray(cards)) return '';
    // Review finding on #2123 (CHATGPT2, 2c6f3b0f): this fallback names only the Bills minimum, which is neither the
    // published paid-back value nor the published total. Every Credit row keeps the paid / total shape, so with no
    // published Credit line the card's paid and total are two dashes, never the minimum.
    return cards.map(card => `<li class="wf-card" data-row="card" data-debt-id="${escape(card && card.debtId)}"><span class="wf-name"><b>${escape(cardLabel(ctx, card && card.debtId))}</b></span>`
      + `<span class="wf-amt wf-card-figures"><span class="wf-card-ratio">${DASH} <i aria-hidden="true"> / </i> ${DASH}</span></span></li>`).join('');
  }

  const PAID_SOURCE = 'stackSummary.credit.totals.minimumsPaidCapped';
  const DUE_SOURCE = 'stackSummary.credit.totals.minimumsDue';
  const cardCell = (view, amount, source, trust, format = repaymentMoney) => isAmount(amount)
    ? `<span class="n${est(view, trust)}" data-source="${source}">${escape(format(amount))}</span>`
    : `<span class="n" data-source="${source}" data-unpublished="true"></span>${DASH}`;
  // Match stack-credit.js: a $0 target published only because new charges are unknown prints as a dash, never $0.
  const isUnknownZero = target => !!target && target.amount === 0 && Array.isArray(target.reasons)
    && target.reasons.includes('new-charges-unavailable');

  // A held card can have a separately published receipt, not a settled repayment total.
  const paidField = line => !isAmount(line.paidBack?.amount) && line.cardActivityHold === true
    && isAmount(line.confirmedPaymentSent?.amount) && line.confirmedPaymentSent.amount > 0
    ? 'confirmedPaymentSent' : 'paidBack';

  // Each figure can be known independently, read directly from the Credit stack's published values.
  function targetRows(ctx, view, breakdownRows, lines) {
    const rows = [...breakdownRows];
    for (const line of lines) {
      if (line && (line[paidField(line)]?.amount > 0 || line.minimum?.amount > 0 || line.target?.amount > 0)
        && !rows.some(row => row?.debtId === line.id))
        rows.push({ debtId: line.id });
    }
    // Each row is the card's name and "paid / total" and nothing else (owner, Dale, 2026-12-02: no descriptors, no header
    // label, no Minimum, no Left, no check, no date). Since D3c (owner, Dale, 2026-12-03) the row's two figures are the
    // card's planned repayment (its published minimum for the period) and what has been paid toward it: Forecast's
    // minimumPaid, the posted paying-side amount capped at that minimum, so a pending payment and an unpaired receipt
    // leave the paid cell unpublished. A published $0 minimum prints as $0 (an exact zero, not an unknown); a card
    // whose minimum is unpublished has no planned repayment to print, and a card with no published line has neither
    // figure: two dashes. A line published before D3c carries no minimumPaid field at all: it keeps the figures it
    // was published with, paid back over target. Presence is the key, never the amount: a minimumPaid that is
    // present with its amount withheld stays on the D3c figures, its paid cell a dash. A line under the
    // card-activity hold whose target the hold withheld is the one exception: it keeps the legacy figures,
    // paid back over a target row that stays unpublished. A held line whose published picture stands — its
    // target published — reads the same D3c figures as any other card: the rows carry no hold note
    // (owner, Dale, 2026-12-02; LEAD ruling (a2), 2026-12-05).
    return rows.map(row => {
      const lineIndex = lines.findIndex(line => line && line.id === row?.debtId);
      const line = lines[lineIndex];
      let figure;
      if (line && line.minimumPaid && typeof line.minimumPaid === 'object' && paidField(line) !== 'confirmedPaymentSent'
        && (line.cardActivityHold !== true || isAmount(line.target?.amount))) {
        const path = `stackSummary.credit.lines.${lineIndex}`;
        const planned = isAmount(line.minimum?.amount) ? line.minimum.amount : null;
        const paid = planned === null ? null : line.minimumPaid?.amount;
        figure = `<span class="wf-card-ratio">${cardCell(view, paid, `${path}.minimumPaid.amount`, `${path}.minimumPaid.trust`, repaymentMoney)} <i aria-hidden="true"> / </i> ${cardCell(view, planned, `${path}.minimum.amount`, `${path}.minimum.trust`, repaymentMoney)}</span>`;
      } else if (line) {
        const path = `stackSummary.credit.lines.${lineIndex}`;
        const cell = (field, format) => cardCell(view,
          field === 'target' && isUnknownZero(line.target) ? null : line[field]?.amount,
          `${path}.${field}.amount`, `${path}.${field}.trust`, repaymentMoney);
        figure = `<span class="wf-card-ratio">${cell(paidField(line))} <i aria-hidden="true"> / </i> ${cell('target')}</span>`;
      } else {
        figure = `<span class="wf-card-ratio">${DASH} <i aria-hidden="true"> / </i> ${DASH}</span>`;
      }
      return `<li class="wf-card" data-row="card" data-debt-id="${escape(row && row.debtId)}"><span class="wf-name"><b>${escape(cardLabel(ctx, row && row.debtId))}</b></span>`
        + `<span class="wf-amt wf-card-figures">${figure}</span></li>`;
    }).join('');
  }

  // The tile line is the sum of the dropdown's rows (D3c): what has been paid toward the period's planned
  // card repayments, capped per card, over the sum of those planned repayments — both published totals, so
  // the line and its rows cannot disagree. The D3c figures key on the one total only D3c publishes,
  // minimumsPaidCapped: a view saved before D3c carries minimumsDue (published earlier) but no capped total
  // and no per-line minimumPaid, so it keeps the line it was saved with: paid back over the Surplus's Credit
  // term, a dash after the slash when that term is withheld. A capped total that is present but withheld
  // (its amount null) is a D3c view: the paid cell stays a dash, never the saved paid-back figure.
  function creditFigure(view) {
    const capped = readPath(view, PAID_SOURCE);
    if (capped && typeof capped === 'object') {
      const due = readPath(view, DUE_SOURCE);
      const lines = view.stackSummary?.credit?.lines;
      if (capped.amount === 0 && due?.amount === 0 && capped.trust === 'unavailable'
          && Array.isArray(lines) && !lines.some(line => isAmount(line?.minimumPaid?.amount))) {
        // A published zero due is meaningful. It does not prove an
        // observed payment of zero. Keep the deduction on its own.
        return due.trust === 'unavailable' ? DASH : '<span class="wf-of">'
          + cardCell(view, due.amount, DUE_SOURCE + '.amount', DUE_SOURCE + '.trust', repaymentMoney) + ' due</span>';
      }
      const paidCell = cardCell(view, capped.amount === 0 && capped.trust === 'unavailable' ? null : capped.amount,
        PAID_SOURCE + '.amount', PAID_SOURCE + '.trust', repaymentMoney);
      const dueCell = cardCell(view, due?.amount, DUE_SOURCE + '.amount', DUE_SOURCE + '.trust', repaymentMoney);
      return `<span class="wf-of">${paidCell}<i aria-hidden="true"> / </i>${dueCell}</span>`;
    }
    const paid = readPath(view, 'stackSummary.credit.totals.paidBack');
    if (!paid || typeof paid !== 'object') return amountCell(view, 'credit');
    const paidCell = cardCell(view, paid.amount, 'stackSummary.credit.totals.paidBack.amount', 'stackSummary.credit.totals.paidBack.trust', money);
    // A withheld deduction (the Surplus unavailable) is a dash after the slash, never a dangling slash.
    const deduction = isAmount(readPath(view, lineSource(view, 'credit'))) ? '' : DASH;
    return `<span class="wf-of">${paidCell}<i aria-hidden="true"> / </i>${amountCell(view, 'credit')}${deduction}</span>`;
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
    const price = amount => escape(exactMoney(amount));
    const date = day => '<time datetime="' + escape(day) + '">' + escape(day) + '</time>';
    const categories = facts.categories.length ? '<h3>Budget categories</h3>'
      + facts.categories.map(category => '<details data-settlement-independent-category><summary>'
        + escape(category.label) + (category.spent == null ? '' : ' · Spent ' + price(category.spent))
        + (category.planned == null ? '' : ' · Target ' + price(category.planned)) + '</summary>'
        + category.transactions.map(tx => '<p>' + date(tx.date) + ' ' + escape(tx.payee)
          + ' ' + price(tx.amount) + '</p>').join('') + '</details>').join('') : '';
    return '<section class="stack-waterfall"><p>Settlement evidence unavailable.</p>'
      + '<p>Available items for ' + escape(globalThis.StackBlocks.rangeLabel(facts)) + '</p>'
      + facts.receipts.map(receipt => '<p data-settlement-independent-receipt>' + escape(receipt.label)
        + ' received ' + date(receipt.postedOn) + ': ' + price(receipt.amount) + '</p>').join('')
      + categories + '</section>';
  }

  // The saved amounts and dates come directly from the closing record.
  // Only a later, qualified difference gets a disclosure.
  function originalClose(view) {
    const saved = view.closeStackSurplus, latest = view.stackSummary?.surplus;
    const revision = view.budgetRevision;
    const transfer = latest?.basis === 'posted-payday-transfer' && saved?.basis === 'period-formula';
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
    const amount = surplus && isAmount(surplus.amount) ? surplus.amount : null;
    const recorded = surplus?.recordedBalance;
    let priorBalance = '';
    if (amount === null && selected.lookback && !selected.capturedClose && isAmount(recorded?.amount)
        && recorded.trust === 'estimated' && /^\d{4}-\d{2}-\d{2}$/.test(recorded.asOf)) {
      const date = dueFormat.format(new Date(recorded.asOf + 'T12:00:00Z'));
      priorBalance = `<div class="wf-slab" data-row="recorded-balance"><div class="sl">Balance after deductions</div>
  <span class="n" data-source="stackSummary.surplus.recordedBalance.amount">${escape(exactMoney(recorded.amount))}</span>
  <span class="wf-asof">As of ${escape(date)}</span></div>`;
    }
    // A last recorded snapshot is the period's one figure. Today's rebuild never sits beside it: every row reads a dash, so
    // nothing printed for that period adds up to something else (CLAUDE.md: a contradiction between two figures is a stop).
    const snapshot = amount !== null && surplus.basis === 'last-recorded-snapshot';
    const view = snapshot ? { start: selected.start, stackSummary: { surplus: { ...surplus, deductions: undefined } } } : selected;
    const cell = key => amountCell(view, key) + (snapshot ? DASH : '');
    const budgetToConfirm = !snapshot && view.budgetHold == null && view.budgetHoldStatus === 'to-confirm';
    const budgetCell = budgetToConfirm
      ? `<span class="wf-of">${cell('budget')}<span class="wf-status">to confirm</span></span>`
      : cell('budget');
    // A label chosen by the published sign; no figure is derived from it.
    const deficit = amount !== null && amount < 0;
    const word = deficit ? 'Deficit after deductions' : 'Surplus after deductions';
    if (amount !== null && surplus.basis === 'posted-payday-transfer') {
      const date = dueFormat.format(new Date(surplus.asOf + 'T12:00:00Z'));
      return `<section class="stack-waterfall" data-block="waterfall" data-period="${escape(view.start)}">
  <div class="wf-slab" data-row="surplus"><div class="sl">${word}</div>${amountCell(view, 'surplus', { signed: true })}
  <span class="wf-asof" data-source="stackSummary.surplus.asOf">Transferred ${escape(date)}</span></div>${originalClose(view)}</section>`;
    }
    const open = state.creditOpen === true;
    const cards = snapshot ? '' : creditRows(ctx, view);
    // Paid / due describes the minimums. Only Forecast knows what the
    // period actually deducts after purchases and payments overlap.
    const creditTerm = readPath(view, LINE_SOURCES.credit);
    const due = readPath(view, DUE_SOURCE)?.amount;
    const paid = readPath(view, PAID_SOURCE);
    const difference = !snapshot && paid && typeof paid === 'object' && isAmount(readPath(view, LINE_SOURCES.surplus))
      && isAmount(creditTerm) && isAmount(due) && creditTerm !== due
      ? '<div class="wf-credit-deduction">Deducted ' + amountCell(view, 'credit') + '</div>' : '';
    const credit = `<li class="wf-line wf-credit ${open ? 'open' : ''}" data-row="credit">
      <button type="button" class="wf-toggle" data-wf-toggle="credit" aria-expanded="${open}"${cards ? '' : ' disabled'}>
        <span class="op" aria-hidden="true">−</span><span class="lab">${mark('credit')}Credit</span>${snapshot ? amountCell(view, 'credit') + DASH : creditFigure(view)}</button>
      ${difference}<ul class="wf-cards"${open ? '' : ' hidden'}>${cards}</ul></li>`;
    const sheetKey = mortgageSheetKey(view);
    const mortgage = sheetKey
      ? `<li class="wf-line wf-tap" data-row="mortgage"><button type="button" class="wf-toggle" data-stack-sheet="${escape(sheetKey)}">
        <span class="op" aria-hidden="true">−</span><span class="lab">${mark('mortgage')}Mortgage</span>${cell('mortgage')}</button></li>`
      : line('−', 'Mortgage', cell('mortgage'), '', 'mortgage');
    // A withheld surplus shows its name and a dash, no sentence (owner, 2026-11-20: no explanatory text on the page).
    const surplusToConfirm = !snapshot && amount === null && surplus && surplus.status === 'to-confirm';
    const dash = amount === null ? (surplusToConfirm ? '<span class="wf-status">to confirm</span>' : DASH) : '';
    // A last recorded snapshot says when it was recorded (Dale 2026-12-01); it is never presented as a close.
    const asOf = amount !== null && surplus.basis === 'last-recorded-snapshot' && /^\d{4}-\d{2}-\d{2}$/.test(surplus.asOf || '')
      ? `<span class="wf-asof" data-source="stackSummary.surplus.asOf">As of ${escape(dueFormat.format(new Date(surplus.asOf + 'T12:00:00Z')))}</span>` : '';
    // Surplus subtracts linked savings-item spending, so the rows show it: its own line, the published term as is, only when
    // Forecast published it and it is not zero. A zero or absent term adds nothing, so the markup is exactly what it was.
    const itemTerm = readPath(view, lineSource(view, 'savingsItem'));
    const savingsItem = isAmount(itemTerm) && itemTerm !== 0
      ? `\n    ${line('−', 'Savings items', amountCell(view, 'savingsItem'), '', 'savings-item')}` : '';
    const hold = view.stackSummary?.income?.earlyDeposit;
    const incomeHold = hold?.status === 'to-confirm' ? `\n  <ul class="wf-math" aria-label="Income to confirm">
      ${hold.planned.map(({ date, amount }, i) => {
        const source = `stackSummary.income.earlyDeposit.planned.${i}`;
        const when = dueFormat.format(new Date(date + 'T12:00:00Z'));
        const planned = isAmount(amount)
          ? `<span class="n${est(view, source + '.trust')}" data-source="${source}.amount">${escape(money(amount))}</span>` : DASH;
        return line('', `Planned income · ${when} to confirm`, planned, '', 'income-plan-to-confirm');
      }).join('')}
      ${line('', 'Early deposit to confirm', '', '', 'early-deposit-to-confirm')}
    </ul>` : '';
    return `<section class="stack-waterfall" data-block="waterfall" data-period="${escape(view.start || '')}"${surplus && surplus.projected ? ' data-projected="true"' : ''}>${incomeHold}
  <ul class="wf-math">
    ${line('', 'Dale’s income', cell('dale'), '', 'dale')}
    ${line('+', 'Amanda’s income', cell('amanda'), '', 'amanda')}
    ${otherIncomeLine(view, cell, snapshot, state)}
    ${line('=', 'Total income', cell('total'), 'tot', 'total')}
    ${line('−', 'Bills', cell('bills'), '', 'bills')}
    ${line('−', 'Budget', budgetCell, '', 'budget')}
    ${mortgage}
    ${credit}${savingsItem}
  </ul>
  <div class="wf-slab${deficit ? ' neg' : ''}" data-row="surplus"><div class="sl"><span aria-hidden="true">=</span> ${word}</div>${amountCell(view, 'surplus', { signed: true })}${dash}${asOf}</div>${priorBalance}${originalClose(view)}
</section>`;
  }

  // The held-plan close is a Forecast view of its own. Keep the archived
  // Balance After Deductions distinct from the timeline's Stack surplus.
  function savedCloseHtml(view, Forecast) {
    const dollars = value => isAmount(value) ? money2(value) : 'Unavailable';
    const known = (value, trust) => isAmount(value) && ['calculated', 'estimated'].includes(trust);
    const row = (label, value, attributes = '') => '<li class="wf-line"><span class="lab">'
      + escape(label) + '</span><span class="n"' + attributes + '>' + escape(value) + '</span></li>';
    const detail = (label, value, rows) => `<details class="wf-saved-detail">
      <summary class="wf-line"><span class="lab">${label}</span><span class="n">${escape(value)}</span></summary>
      <ul class="wf-math">${rows}</ul></details>`;
    const formatDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '')
      ? dueFormat.format(new Date(value + 'T12:00:00Z')) : '';
    const close = view.capturedClose;
    const captured = Forecast.financialDate(close.capturedAt);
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
      ['heldOutflowSpending', 'To confirm (not spending)'],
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
        + (isAmount(other) ? '' : '<li data-other-income-unobserved>Other income is not observed for this period.</li>');

    const bills = (view.bills || []).map(bill => {
      const carried = bill.status === 'carried' || bill.settlement === 'carried';
      const status = carried ? 'carried at close' : bill.status;
      const face = bill.settlementBasis === 'schedule-trust-on-due'
        ? 'Settled by schedule \u00b7 payment not observed' : status;
      const label = [globalThis.StackBlocks.billName(bill.label), formatDate(bill.date), face].filter(Boolean).join(' \u00b7 ');
      const amount = known(bill.movement, bill.displayAmountTrust)
        ? (bill.movement > 0 ? '+' : '') + dollars(bill.movement) : 'Unavailable';
      // The existing bill-detail renderer can print the saved occurrence and
      // its payment state. The held observation cannot contribute evidence.
      return '<li>' + BillDetail.html(bill, null, { label, amount, status }) + '</li>';
    }).join('');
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
      <div class="wf-slab${amount < 0 ? ' neg' : ''}" data-budget-period-result data-budget-result-trust="${trust}">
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

  return { render, html, selectedView, mortgageSheetKey, LINE_SOURCES };
});
