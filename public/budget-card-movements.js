'use strict';
/* Copy Forecast's sealed card movement publication. No ledger arithmetic,
 * balance inference, minimum allocation, provider calls or money writes.
 * Card detail opens through the native Budget detail sheet
 * (budgetDetailSheetController in public/plan.js): the trigger carries
 * aria-haspopup="dialog" and, once wired, aria-controls naming the actual
 * dialog. There is no inline expansion state here — the sheet controller
 * records the stable card identity (data-budget-card-toggle /
 * data-budget-card-panel) at open() and restores it across remounts. */
(function init(root, factory) {
  const api = factory(typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./display-name') : root.DisplayName);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BudgetCardMovements = api;
})(globalThis, function buildApi(DisplayName) {
  const escape = value => String(value == null ? '' : value).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reasons = {
    'opening-unavailable': 'Opening balance unavailable', 'closing-unavailable': 'Closing balance unavailable',
    'opening-unqualified': 'Opening evidence unconfirmed', 'closing-unqualified': 'Closing evidence unconfirmed',
    'posted-coverage-incomplete': 'Posted coverage incomplete', 'observation-unavailable': 'Observation unavailable',
    'future-not-observed': 'Future period not observed', 'selected-period-unavailable': 'Selected period unavailable',
    'balance-ledger-discrepancy': 'Balances and posted activity do not reconcile',
    'endpoint-identity-conflict': 'Balance evidence conflicts', 'unmapped-card-identity': 'Account identity unconfirmed',
    'transaction-evidence-unconfirmed': 'Transaction evidence unconfirmed', 'transaction-amount-unqualified': 'Transaction amount unconfirmed',
    'transaction-date-unqualified': 'Transaction date unconfirmed', 'transaction-identity-unqualified': 'Transaction identity unconfirmed',
    'duplicate-identity': 'Duplicate transaction identity', 'parent-coverage-unqualified': 'Split transaction coverage unconfirmed',
    'movement-total-overflow': 'Movement total unavailable'
  };
  const kinds = { charge: 'Posted charge', payment: 'Posted payment · household purpose unconfirmed',
    refund: 'Posted refund', interest: 'Posted interest', 'credit-unconfirmed': 'Credit · type unconfirmed',
    'rewards-redemption': 'Posted rewards redemption',
    'movement-unconfirmed': 'Movement · type unconfirmed' };
  // Face rule (Atlas UI task 2 second follow-on): the trigger's
  // right-hand slot prints the publication's own reported balance as the
  // bare amount — no 'Balance' prefix, no as-of date, no source suffix,
  // for every card — or, when the publication carries no usable reported
  // balance, the state word 'Unavailable' in the same slot. A malformed
  // (non-finite or non-numeric) amount is rejected the same way, never
  // rendered as a figure. Provenance — the dated observation and its
  // manual-statement source — lives in the detail panel, which keeps the
  // complete evidence for every card. The face also copies Forecast's
  // separate postedMovement below the balance. Endpoint reconciliation
  // and its evidence wording remain in the unchanged detail panel.
  // Face display name: the Amazon card — canonical id 'mbna' in
  // Forecast's identity table — prints exactly 'Amazon' on the trigger;
  // every other card keeps its publication label, and the panel heading
  // and screen-reader action keep the full publication label.
  // Heading rule (Systems Review 5485851551 R1): the strip's semantic
  // heading and the region's accessible name are exactly 'Credit cards'
  // in every state — no 'Card movement' name and no period dates in the
  // heading. The blend skin's painted tile title repeats the same words;
  // the contract lives here, in the semantics every skin shares.
  // A manual-statement balance dated before the page's own date prints a
  // small "as of <date>" beside it. Display only: a provider-fresh row, a
  // same-day statement and an undated one print exactly as before.
  const staleManual = (card, asOf) => card.manualStatement === true && typeof asOf === 'string'
    && typeof card.reportedBalance?.date === 'string' && card.reportedBalance.date < asOf;
  // For a stale balance use the observation date from Forecast's freshness verdict.
  const staleEstimate = (card, format) => {
    const verdict = format && format.cardFreshness && card && card.id != null ? format.cardFreshness[card.id] : null;
    return verdict && verdict.trust === 'estimated' ? verdict : null;
  };
  const balance = (card, money, day, asOf, format) => {
    const reported = card.reportedBalance;
    if (!reported || typeof reported.amount !== 'number' || !Number.isFinite(reported.amount))
      return '<span class="card-movement-sr">Reported balance </span><span class="card-movement-balance is-unavailable">Unavailable</span>';
    const stale = staleEstimate(card, format);
    const date = stale ? stale.balanceAsOf : reported.date;
    const note = stale || staleManual(card, asOf)
      ? ` <small class="card-movement-asof" data-card-movement-asof>${date ? 'as of ' + day(date) : 'undated'}</small>` : '';
    return `<span class="card-movement-sr">Reported balance </span><span class="card-movement-balance">${money(reported.amount)}${note}</span>`;
  };
  const movement = (card, money, day) => {
    // A1/item 20: keep #1130's LOC metric exclusion explicit. This same
    // native trigger opens the existing activity drawer; no LOC net is added.
    if (card.id === 'heloc') return '<small class="card-movement-net is-flat" data-card-movement-scope="activity-details">Activity in details</small>';
    const row = card.postedMovement;
    if (!row || row.trust !== 'calculated' || row.completeness !== 'complete'
      || !Array.isArray(row.reasons) || row.reasons.length || typeof row.magnitude !== 'number'
      || !Number.isFinite(row.magnitude) || row.magnitude < 0
      || row.observation?.kind !== 'provider-balance' || typeof row.observation.date !== 'string'
      || !row.observation.date || typeof row.observation.showDate !== 'boolean'
      || !['up', 'down', 'flat'].includes(row.direction)
      || (row.direction === 'flat' ? row.magnitude !== 0 : row.magnitude === 0))
      return '<small class="card-movement-net is-unavailable" data-card-posted-movement="unavailable" aria-label="Posted movement unavailable">Unavailable</small>';
    const text = (row.direction === 'flat' ? 'No change this period'
      : (row.direction === 'up' ? '+' : '−') + money(row.magnitude) + ' this period')
      + (row.observation.showDate ? ' · balance as of ' + day(row.observation.date) : '');
    return `<small class="card-movement-net is-${escape(row.direction)}" data-card-posted-movement="${escape(row.direction)}" data-trust="calculated">${text}</small>`;
  };
  function html(pub, format) {
    if (!pub || pub.schema !== 'atlas-card-period-movements/v1'
      || pub.source !== 'Forecast.cardPeriodMovements' || pub.currency !== 'CAD' || !Array.isArray(pub.cards)) return '';
    const money = value => typeof value === 'number' && Number.isFinite(value) ? escape(format.money(value)) : 'Unavailable';
    // One malformed card or transaction degrades only itself: it prints an
    // Unavailable row and every other card and row still renders.
    const safe = (render, fallback) => item => {
      try { return render(item); } catch (err) { return fallback(item); }
    };
    const cardName = card => escape(card && typeof card.label === 'string' && card.label ? card.label : 'Card');
    const cardId = card => escape(card && card.id != null ? card.id : '');
    const rows = list => (Array.isArray(list) ? list : []);
    // A missing or non-list collection is unreadable, never an observed empty
    // list: it can never support "no movements returned".
    const unreadableList = name => `<p class="card-movement-note" data-card-movement-list="unavailable">${name} activity unavailable — this list could not be read.</p>`;
    const day = value => value ? escape(format.date(value)) : 'Date unavailable';
    const allocationConfirmed = tx => {
      const row = tx && tx.paymentAllocation;
      return row?.status === 'reconciled' && !tx.pending
        && ['payment', 'reversal'].includes(row.kind)
        && typeof row.backfill === 'number' && Number.isFinite(row.backfill) && row.backfill >= 0
        && typeof row.cardPayment === 'number' && Number.isFinite(row.cardPayment) && row.cardPayment >= 0;
    };
    const allocation = tx => {
      const row = tx.paymentAllocation;
      if (!row) return '';
      const confirmed = allocationConfirmed(tx);
      const why = {
        'coverage-reversal-unconfirmed': 'Reversal match or allocation unconfirmed.',
        'coverage-identity-ambiguous': 'Transaction identity ambiguous; allocation unconfirmed.',
        'coverage-replacement-ambiguous': 'Pending/posted identity unconfirmed; allocation unavailable.',
        'coverage-currency-or-amount-unconfirmed': 'Transaction units or amount unconfirmed.',
        'coverage-allocation-conflict': 'Allocation claims conflict; purchase coverage unconfirmed.',
        'coverage-reversal-allocation-conflict': 'Reversal allocation claims conflict; amounts unconfirmed.',
        'credit-type-or-purpose-unconfirmed': 'Credit type and household purpose unconfirmed.'
      };
      const text = confirmed
        ? row.kind === 'reversal'
          ? 'Confirmed allocation reversal: purchase coverage removed ' + money(row.backfill) + ' / other allocation reversed ' + money(row.cardPayment)
          : 'Confirmed payment allocation: purchase coverage ' + money(row.backfill) + ' / other allocation ' + money(row.cardPayment)
        : escape(why[row.reason] || 'Payment match or purchase purpose unconfirmed.');
      const purchases = confirmed ? (Array.isArray(row.purchases) ? row.purchases : []).map(purchase =>
        '<small>' + day(purchase.date) + ' · ' + escape(purchase.categoryLabel || 'Category unavailable')
          + ' · ' + money(purchase.amount) + '</small>').join('') : '';
      return '<small data-card-payment-allocation="' + (confirmed ? 'reconciled' : 'unreconciled') + '">'
        + text + '</small>' + purchases;
    };
    // The payment cautions qualify movements. They print, word for word,
    // unless the panel itself states an observed empty period: both lists
    // read, both empty, both under a complete provider response, and not a
    // future period. An unreadable list, incomplete coverage or a future
    // period is not an observed empty list, so the caution stays. The
    // allocation caution prints whenever a listed row carries an allocation.
    const observedEmpty = card => Array.isArray(card.posted) && card.posted.length === 0
      && Array.isArray(card.pending) && card.pending.length === 0
      && card.postedCoverage === 'complete-provider-response'
      && card.pendingCoverage === 'complete-provider-response' && pub.role !== 'future';
    const listed = card => !observedEmpty(card);
    const allocated = card => [...rows(card.posted), ...rows(card.pending)].some(tx => tx && tx.paymentAllocation);
    const reported = card => card.reportedBalance && typeof card.reportedBalance.amount === 'number'
      && Number.isFinite(card.reportedBalance.amount) ? card.reportedBalance : null;
    // Panel lead (Atlas-approved card-detail panel cleanup): the panel
    // opens with the publication's own reported balance — the amount, its
    // as-of date and the manual-statement qualification stay attached to
    // the lead — or with the unavailable state when the publication
    // carries no usable reported balance. Nothing is inferred: a missing
    // balance is never printed as $0.00, and a published $0 stays $0.00.
    const lead = card => {
      const stock = reported(card);
      const stale = staleEstimate(card, format);
      return stock
        ? `<p class="card-movement-lead">Reported balance ${money(stock.amount)} · ${day(stock.date)}${card.manualStatement ? ' · Manual statement observation' : ''}${stale ? ' · ' + escape((stale.reason || 'Balance older than this statement cycle').replace(/^estimate — /i, '')) : ''}</p>`
        : '<p class="card-movement-lead">Reported balance Unavailable</p>';
    };
    // The period endpoints and their remnant evidence sit behind one
    // native disclosure, collapsed initially. Every figure, date and
    // qualification that printed before still prints, verbatim, inside.
    const balanceDetails = card => `<details class="card-movement-details"><summary>Balance and payment details</summary>
        <div class="card-movement-balances"><span><small>Opening · ${day(card.opening?.date)}</small><strong>${money(card.opening?.amount)}</strong></span><span><small>Closing · ${day(card.closing?.date)}</small><strong>${money(card.closing?.amount)}</strong></span></div>
        ${card.reasons.length ? `<p class="card-movement-evidence">${card.reasons.map(reason => escape(reasons[reason] || 'Evidence unconfirmed')).join(' · ')}. Net change remains unavailable.</p>` : ''}
        ${reported(card) ? '<p class="card-movement-evidence">This dated observation does not establish both period endpoints.</p>' : ''}
        ${pub.observationAsOf ? `<p class="card-movement-evidence">Provider observation · ${day(pub.observationAsOf)}</p>` : ''}
      </details>`;
    // A card-side payment credit (a non-HELOC card's row Forecast published as kind 'payment') is titled by the one
    // display constant (DisplayName, display only); every other row keeps its item name, else its published payee.
    const paymentTitle = DisplayName && DisplayName.CARD_PAYMENT_TITLE;
    const title = tx => tx.cardPaymentTitle === true && paymentTitle ? paymentTitle
      : typeof tx.displayName === 'string' && tx.displayName ? tx.displayName : tx.payee;
    const titled = card => tx => card && card.id !== 'heloc' && tx && tx.kind === 'payment' ? { ...tx, cardPaymentTitle: true } : tx;
    const transactionRow = tx => `<div class="card-movement-row" data-card-movement-transaction="${escape(tx.id)}" data-card-movement-kind="${escape(tx.kind)}">
      <time datetime="${escape(tx.date)}">${day(tx.date)}</time><span><b>${escape(title(tx))}</b><small>${tx.pending ? 'Pending authorization' : allocationConfirmed(tx) ? tx.paymentAllocation.kind === 'reversal' ? 'Posted allocation reversal' : 'Posted payment' : tx.paymentAllocation?.kind === 'reversal' ? 'Posted movement · reversal allocation unconfirmed' : escape(kinds[tx.kind] || 'Movement · type unconfirmed')}</small>${allocation(tx)}</span>
      <span class="card-movement-amount ${tx.pending ? '' : 'is-' + escape(tx.direction)}">${tx.direction === 'up' ? '+' : tx.direction === 'down' ? '−' : ''}${money(tx.magnitude)}</span></div>`;
    const transaction = safe(transactionRow, () =>
      '<div class="card-movement-row" data-card-movement-transaction="unavailable"><span><b>Transaction unavailable</b><small>This row could not be read</small></span><span class="card-movement-amount">Unavailable</span></div>');
    const trigger = safe(card => `<button type="button" class="card-movement-trigger" data-budget-card-toggle="${escape(card.id)}" aria-haspopup="dialog"><span class="card-movement-title">${escape(card.id === 'mbna' ? 'Amazon' : card.label)}<span class="card-movement-chevron" aria-hidden="true">⌄</span></span>${balance(card, money, day, pub.asOf, format)}${movement(card, money, day)}<span class="card-movement-sr">Show ${escape(card.label)} activity</span></button>`,
      card => `<button type="button" class="card-movement-trigger" data-budget-card-toggle="${cardId(card)}" data-card-movement-unavailable="true" aria-haspopup="dialog"><span class="card-movement-title">${cardName(card)}<span class="card-movement-chevron" aria-hidden="true">⌄</span></span><span class="card-movement-balance is-unavailable">Unavailable</span><span class="card-movement-sr">Show ${cardName(card)} activity</span></button>`);
    return `<section class="card-movement-strip" data-budget-card-movements data-card-period-start="${escape(pub.start)}" data-card-period-end="${escape(pub.end)}" aria-label="Credit cards">
      <div class="card-movement-heading"><h2>Credit cards</h2><p>Posted${pub.through ? ' through ' + day(pub.through) : ' activity not observed'}</p></div>
      <div class="card-movement-track">${pub.cards.map(trigger).join('')}</div>
      ${pub.cards.map(safe(card => `<section class="card-movement-panel" id="budget-card-panel-${escape(card.id)}" data-budget-card-panel="${escape(card.id)}" aria-label="${escape(card.label)} activity" hidden>
        ${lead(card)}
        ${balanceDetails(card)}
        <h4 class="card-movement-ledger-heading">Posted activity${!Array.isArray(card.posted) ? ' · unavailable' : card.postedCoverage === 'complete-provider-response' ? '' : ' · coverage incomplete'}</h4>
        ${!Array.isArray(card.posted) ? unreadableList('Posted') : card.posted.map(titled(card)).map(transaction).join('') || `<p class="card-movement-note">${card.postedCoverage === 'complete-provider-response' && pub.role !== 'future' ? 'No posted movements returned in this period.' : 'No qualified posted activity available.'}</p>`}
        <div class="card-movement-pending"><h4 class="card-movement-ledger-heading">Pending</h4>${!Array.isArray(card.pending) ? unreadableList('Pending') : card.pending.map(titled(card)).map(transaction).join('') || `<p class="card-movement-note">${card.pendingCoverage === 'complete-provider-response' ? 'No pending authorizations returned.' : card.pendingCoverage === 'not-observed' ? 'Pending activity not observed for this selected period.' : 'Pending coverage unavailable.'}</p>`}</div>
        ${listed(card) ? `<p class="card-movement-note">Payments reduce the ${card.id === 'heloc' ? 'HELOC' : 'card'} balance. ${card.id !== 'heloc' && rows(card.posted).some(allocationConfirmed) ? 'Household allocation does not automatically settle scheduled minimums; lender confirmation remains separate.' : 'Purpose unconfirmed: payments do not automatically settle scheduled minimums; lender confirmation remains separate.'}</p>` : ''}
        ${card.id !== 'heloc' && allocated(card) ? '<p class="card-movement-note">Payment and reversal allocations are shown separately. This window does not establish historical coverage or available cash. Issuer minimum satisfaction remains separate.</p>' : ''}
      </section>`, card => `<section class="card-movement-panel" id="budget-card-panel-${cardId(card)}" data-budget-card-panel="${cardId(card)}" data-card-movement-unavailable="true" aria-label="${cardName(card)} activity" hidden><p class="card-movement-lead">${cardName(card)} activity unavailable — this card could not be read.</p></section>`)).join('')}</section>`;
  }
  function wire(mount, sheet) {
    if (!mount || typeof mount.querySelector !== 'function') return;
    const strip = mount.querySelector('[data-budget-card-movements]');
    if (!strip) return;
    const dialog = mount.querySelector('[data-budget-detail-sheet]');
    const buttons = [...strip.querySelectorAll('[data-budget-card-toggle]')];
    const panels = [...strip.querySelectorAll('[data-budget-card-panel]')];
    buttons.forEach(button => {
      button.setAttribute('aria-haspopup', 'dialog');
      if (dialog?.id) button.setAttribute('aria-controls', dialog.id);
      button.addEventListener('click', () => {
        if (!sheet || typeof sheet.open !== 'function') return;
        const id = button.getAttribute('data-budget-card-toggle');
        const panel = panels.find(node => node.getAttribute('data-budget-card-panel') === id);
        if (!panel) return;
        // The sheet re-homes this same panel node across opens, so an
        // expanded balance disclosure would otherwise survive a close;
        // the panel always opens with the disclosure collapsed.
        const details = typeof panel.querySelector === 'function'
          ? panel.querySelector('details.card-movement-details') : null;
        if (details) details.open = false;
        sheet.open(panel, button, panel.getAttribute('aria-label') || 'Card activity');
      });
    });
  }
  return { html, wire };
});
