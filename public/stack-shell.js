/* Stack Wallet page shell (B1, lead dispatch 2026-11-19; design: the Stack Wallet artifact, invented data).
 *
 * The Budget page: every request to / is this page (C1 S6 removed the old page's route; any ?view= value is
 * ignored). Fail-safe: if the shell itself throws while drawing, or a stylesheet or block script fails to load, it
 * shows its own retry state (a message and a Retry button that reloads the page). There is no other page to fall back
 * to and never a blank page. A failing block only empties its own container.
 *
 * Otherwise it owns:
 *   - flag routing: <html class="stack-view">, the Stack stylesheets, and #stack-root in place of the current page;
 *   - the one Forecast call for the page, made with the same input builder the current page uses
 *     (Forecast.budgetRecommendInputs, default knobs, the same ATLAS-080 settlement outcome);
 *   - period-selection state (selectedPeriodKey), shared by every block;
 *   - the block registry: window.StackBlocks.register(name, renderFn), renderFn(container, ctx),
 *     ctx = { data, plan, recommendation, selectedPeriodKey, Forecast };
 *   - the title, the quiet "Last updated" line, and the timeline chips.
 *
 * L-001: this file prints what Forecast publishes and does no arithmetic on money, with one exception: what is left of a
 * card's two amounts (StackBlocks.leftOf). A chip prints its period's published stackSummary.surplus amount, or nothing
 * when Forecast has not published one (F8: never $0).
 */
// Fail-safe, start-up: a throw anywhere in the shell's set-up is caught here, so the page shows its retry state (never
// blank) and no uncaught error escapes.
(function () {
// One durable fail state for the whole shell. Every failure path (start-up, after the App hook, while drawing) sets
// it, and a registered render never draws again once it is set.
let failed = false;
// The Stack page's own retry state. It is the only failure surface: the page never hands over to another page. It
// needs no stylesheet and no block script (either may be what failed): it is plain text and one button, shown in
// #stack-root with everything else in .wrap hidden inline, so a stylesheet that never loaded cannot let other markup
// show beside it. Retry reloads the page (a fresh data request through the normal start-up).
function showRetry(error) {
  failed = true;
  if (typeof console !== 'undefined') console.error('stack page failed', error);
  if (typeof document === 'undefined' || !document.documentElement) return;
  try {
    window.StackSheet?.close?.();
    document.documentElement.classList.add('stack-view');
    const wrap = document.querySelector('.wrap') || document.body;
    let el = document.getElementById('stack-root');
    if (!el) {
      el = document.createElement('main');
      el.id = 'stack-root';
      el.className = 'stack-root';
      wrap.appendChild(el);
    }
    for (const child of Array.from(wrap.children)) {
      if (child !== el && child.id !== 'stack-root' && !child.hasAttribute('data-boot-notice')
        && !(child.classList && child.classList.contains('running-build'))) child.style.display = 'none';
    }
    // CORE1-r4 R48 (C): the page's scripts do not match (its calculator did not load). Say so, show no figure, offer a reload.
    el.innerHTML = error && error.code === 'forecast-build-mismatch'
      ? '<section class="stack-retry" data-stack-retry-state data-stack-build-mismatch role="alert"><h1>Budget</h1>'
        + '<p>This page loaded an incomplete set of its files, so no figures are shown. Reload the page to load them all.</p>'
        + '<button type="button" data-stack-retry>Reload</button></section>'
      : '<section class="stack-retry" data-stack-retry-state role="alert"><h1>Budget</h1>'
      + '<p>The Budget page could not be shown. Nothing is out of date or wrong; it just did not draw.</p>'
      + '<button type="button" data-stack-retry>Retry</button></section>';
    el.querySelector('[data-stack-retry]').addEventListener('click', () => location.reload());
  } catch (inner) {
    if (typeof console !== 'undefined') console.error('stack retry state failed', inner);
  }
}
try {
(function () {
  'use strict';
  const ORDER = ['waterfall', 'cards', 'credit', 'sheet'];
  const renderers = new Map();
  const WHOLE = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 0, maximumFractionDigits: 0, roundingMode: 'halfExpand', signDisplay: 'never' });
  const CENTS = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 2, maximumFractionDigits: 2, roundingMode: 'halfExpand', signDisplay: 'never' });
  const ZERO = WHOLE.format(0), ZERO_CENTS = CENTS.format(0);
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const StackBlocks = {
    register(name, renderFn) {
      if (typeof name !== 'string' || typeof renderFn !== 'function') return;
      renderers.set(name, renderFn);
      if (state.ready) renderAll();
    },
    names: () => [...renderers.keys()],
    // The one drawing ratio the blocks share (lead ruling, 2026-11-19): a bar's fill, 0 to 1, from two published
    // figures. Drawing only: never printed, never used for a status, colour or decision. null (no bar) unless both
    // figures are published numbers and the whole is above zero.
    barWidth(part, whole) {
      if (typeof part !== 'number' || typeof whole !== 'number' || !Number.isFinite(part) || !Number.isFinite(whole)
        || whole <= 0) return null;
      return Math.min(1, Math.max(0, part / whole));
    },
    // The published-trust reading (B5): a figure whose published trust is 'estimated', or any figure of a pay period
    // Forecast publishes as projected (evidenceState 'projected'). Read from the published trust, never inferred. It
    // still gates content (for example, no minimum-paid check in a projected period); it no longer changes how a
    // figure looks (estClass below).
    isEstimated(trust, view) {
      return trust === 'estimated' || !!(view && typeof view === 'object' && view.evidenceState === 'projected');
    },
    // The one visual trust treatment, now none (owner decision, Dale, 2026-11-23, given directly to the builder: "remove
    // all estimate styling"; #821 7112693071): every Budget figure draws the same whatever its trust. The trust is still
    // published and read; only its look is gone. An unknown or unavailable figure still prints a dash, never $0.
    estClass() { return ''; },
    // A bill's printed name (owner decision, Dale, queued 2026-11-22): the plan's label without its timing qualifiers,
    // "(estimated timing)" and "— <date> posting unknown", as the classic page already drops "posting unknown"
    // (plan.js glanceLineLabel). Display only: the label Forecast publishes is unchanged, and the trust of the amount is
    // still published and still drawn, in the bill's tap-in sheet. Never empty: an all-qualifier label prints as given.
    billName(label) {
      const raw = typeof label === 'string' ? label.replace(/\s+/g, ' ').trim() : '';
      const name = raw.replace(/\s*\(\s*estimated timing\s*\)/ig, '')
        .replace(/(?:\s*[\u2014\u2013]|\s+-)\s*[^\u2014\u2013]*?posting unknown\s*$/i, '')
        .replace(/\s*posting unknown\s*/ig, ' ').replace(/\s+/g, ' ').trim();
      return name || raw;
    },
    // The label a bill has in any period that names it, for a saved row that keeps none.
    billLabel(recommendation, bill) {
      if (typeof bill?.label === 'string' && bill.label.trim()) return bill.label;
      const id = String(bill?.id).split('#carried@')[0];
      for (const view of recommendation?.payPeriodViews || []) for (const row of view?.bills || []) {
        if (row?.id === id && typeof row.label === 'string' && row.label.trim()) return row.label;
      }
      return '';
    },
    // The one way the Stack page prints a published amount (design: whole dollars). Display only: the published value
    // is rounded to the dollar for printing (half away from zero, so $2.50 prints $3 and −$2.50 prints −$3) and is
    // never used again; no sum, status or decision reads the printed text. A true minus sign; with signed, a plus on a
    // positive amount. An amount that prints as $0 carries no sign. '' for anything that is not a published number.
    // With cents, print any published fractional amount to the cent ($12.50, but $150 for a whole amount).
    // With fixedCents (off by default; only the card sheet's qualified Spent / Paid back / Still to pay back group opts in, so the
    // three rows print at one precision), print every amount to the cent, whole ones too ($150.00). Signs and zero are as for cents.
    money(value, { signed = false, cents = false, fixedCents = false } = {}) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '';
      const fmt = fixedCents || (cents && !Number.isInteger(value)) ? CENTS : WHOLE;
      const text = fmt.format(value);
      if (text === (fmt === CENTS ? ZERO_CENTS : ZERO)) return text;
      return (value < 0 ? '\u2212' : signed ? '+' : '') + text;
    },
    // SEAM1-r6 (TL ruling 2; display only): the ONE format of a "paid / total" pair, used by the heads of Bills, Budget and Credit
    // (and Credit's unassigned note) and by the waterfall's Credit line, so that every surface prints a pair in the same form: whole
    // dollars, as every head and every line of the top card (owner, Dale, 2026-12-29: "clean up the view and get rid of the cents").
    // `beside` is the other side of the pair: where the two differ but would print the same dollar, both print their cents, so a
    // pair never looks complete when it is not ($41.70 / $42).
    pairMoney(value, beside) {
      const alike = typeof beside === 'number' && this.money(value) === this.money(beside);
      return this.money(value, { cents: alike && this.money(value, { cents: true }) !== this.money(beside, { cents: true }) });
    },
    // What is left of a card head's two amounts (owner, Dale, 2026-12-30), the ONE difference of money the page takes: from the
    // unrounded amounts, in cents, null where either is not published; with `over`, more than the whole is the amount above it.
    // `still`, where a card passes it, is Forecast's own figure for what is left: it alone is printed, and null is no figure.
    leftOf({ part, whole, still, word = 'left', over = false }) {
      const known = value => typeof value === 'number' && Number.isFinite(value);
      if (!known(part) || !known(whole) || (still !== undefined && !known(still))) return null;
      const cents = still !== undefined ? Math.round(still * 100) : Math.round(whole * 100) - Math.round(part * 100);
      return over && cents < 0 ? { amount: -cents / 100, word: 'over' } : { amount: Math.max(0, cents) / 100, word };
    },
    // A card head's amounts with the button that lies over them: a tap switches them to what is left and back (turnAmounts).
    // `html` is the figure's own element, unchanged until the first tap. While what is left shows, the two amounts keep their
    // place unseen, so nothing in the head moves. `did` is the first amount's word for a screen reader; a `partial` first
    // amount leaves what is left unknown: a dash.
    headAmounts(card, html, tap) {
      const said = (value, beside) => StackBlocks.pairMoney(value, beside) || 'not available';
      const open = html.indexOf('>'), pair = html.slice(open + 1, html.lastIndexOf('</'));
      const left = tap.partial ? null : StackBlocks.leftOf(tap);
      const printed = left ? StackBlocks.pairMoney(left.amount, 0) : '\u2014';
      const face = {
        pair, left: `<span>${printed}${left ? `<i> ${esc(left.word)}</i>` : ''}</span><span class="stack-unseen" aria-hidden="true">${pair}</span>`,
        pairName: `${tap.name}: ${said(tap.part, tap.whole)} of ${said(tap.whole, tap.part)} ${tap.did}. Show what is left`,
        leftName: `${tap.name}: ${left ? printed + ' ' + left.word : 'not available'}. Show ${tap.did} and total`,
      };
      faces.set(card, face);
      const on = turned.has(card);
      return '<span class="stack-amounts">' + (on ? html.slice(0, open) + ' data-stack-turned>' + face.left + '</span>' : html)
        + `<button type="button" class="stack-turn" data-stack-turn="${esc(card)}" aria-label="${esc(on ? face.leftName : face.pairName)}"></button></span>`;
    },
    // A credit line's name (owner decision, Dale, 2026-11-20; Grok Bot, rule 17: the ledger is the one home for
    // names): the name its Lunch Money account shows (debt.ledgerName, which the live overlay attaches by provider
    // account id, never by name), else the block's own label. A label only: nothing is matched or derived from it.
    cardName(data, debtId, fallback) {
      const debts = data && Array.isArray(data.debts) ? data.debts : [];
      const debt = debtId == null ? null : debts.find(d => d && d.id === debtId);
      const name = debt && typeof debt.ledgerName === 'string' ? debt.ledgerName.trim() : '';
      return name || fallback;
    },
    // A household budget row's published trust, per printed amount, as Forecast publishes it (the reading the current
    // Budget page documents in plan.js householdBudgetRowHtml): the row's trust (or confidence) marks the row; its plan
    // is estimated when plannedTrust is absent or 'estimated' (an Other spending row's plan only when it is dated); its
    // Spent when plannedTrust is 'calculated' (a possible duplicate) or spentTrust is 'estimated'; Left / Over follow
    // the row. An amount whose own trust field says 'estimated' is always estimated (only ever more cautious than the
    // page's reading). Returns trust words for estClass, never a figure.
    budgetTrust(row) {
      const r = row && typeof row === 'object' ? row : {};
      const rowEst = r.trust === 'estimated' || r.confidence === 'estimated';
      const other = r.otherSpending === true || r.needsConfirmation === true;
      const datedPlan = typeof r.targetEffectiveFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.targetEffectiveFrom)
        && typeof r.planned === 'number' && Number.isFinite(r.planned);
      const word = yes => (yes ? 'estimated' : null);
      return {
        planned: word(r.plannedTrust === 'estimated' || (rowEst && (!other || datedPlan) && r.plannedTrust == null)),
        spent: word(r.spentTrust === 'estimated' || (rowEst && r.plannedTrust === 'calculated')),
        remaining: word(rowEst),
      };
    },
  };
  // The cards that show what is left, and both faces of each as last drawn. In this page's memory only: a refresh and another
  // pay period keep the choice, a reload forgets it, and it is neither stored nor sent.
  const turned = new Set(), faces = new Map();
  function turnAmounts(button) {
    const card = button.getAttribute('data-stack-turn'), face = faces.get(card), figure = button.previousElementSibling;
    if (!face || !figure) return;
    const on = !turned.has(card);
    if (on) turned.add(card); else turned.delete(card);
    figure.toggleAttribute('data-stack-turned', on);
    figure.innerHTML = on ? face.left : face.pair;
    button.setAttribute('aria-label', on ? face.leftName : face.pairName);
  }
  // The selected period's range (the header and the sheets' kicker read the same label).
  const rangeDate = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  function rangeLabel(view) {
    const ok = iso => typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso);
    if (!ok(view.start)) return '';
    const a = new Date(`${view.start}T12:00:00Z`);
    if (!ok(view.end)) return rangeDate.format(a);
    const b = new Date(`${view.end}T12:00:00Z`);
    return rangeDate.format(a) + ' \u2013 ' + (a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear()
      ? String(b.getUTCDate()) : rangeDate.format(b));
  }
  StackBlocks.rangeLabel = rangeLabel; // the sheets' kicker reads the same range
  const state = { ready: false, data: null, periods: null, recommendation: null,
    selectedPeriodKey: null, chose: false, settlementFacts: null, savedBudgetClose: null, heldPaydayKey: null, undatedRefresh: false, undatedFollowedNow: false,
    arrivedOn: null }; // the household's day on which `data` came onto this page
  // The page's one question to Forecast, and a fingerprint of everything in it: the plan, the day, the readings and the saved periods.
  // The server puts the same question ahead of time and names its answer by it (scripts/page-answer.js).
  StackBlocks.question = (forecast, d, periods, settlementEvidence = null) => {
    const inputs = forecast.budgetRecommendInputs(d, { periods, settlementEvidence });
    // A plan, a day and inputs that read the same in JSON are the same question.
    const text = JSON.stringify([d.plan, d.meta && d.meta.asOf, inputs]);
    const { imul } = Math;
    let a = 0x9e3779b9, b = 0x85ebca6b;
    for (let i = 0, end = text.length; i < end; i++) {
      const c = text.charCodeAt(i);
      a = imul(a ^ c, 0x5bd1e995); a ^= a >>> 15;
      b = imul(b ^ c, 0x1b873593); b ^= b >>> 13;
    }
    return { inputs, key: [text.length, a >>> 0, b >>> 0].join('-') };
  };
  // The bank reading in `d` as of the last day of a finished period, while its list of purchases is not from after that day: what was bought since
  // may be missing. Null once it is. `start`: that period's first day; without it, the period that ended last. A balance can keep an old date beside a newer list, and one account can lag behind the
  // others, so the bank's own last answer for each account decides: the two chequing accounts and every card used in that period or the one
  // before. Without any such day, the reading's own day does. The server puts this question ahead of time as well.
  StackBlocks.asItRan = (forecast, d, start = null) => {
    const live = d?.liveOverlay, packet = live?.currentPeriodActuals, asOf = d?.meta?.asOf;
    if (live?.applied !== true || !d.plan || !asOf || !packet) return null;
    const cycle = day => (day ? forecast.spendingCycle(d.plan, day) : null), before = day => (day ? forecast.addDays(day, -1) : null);
    const last = before(live.paydayViewAsOf || cycle(asOf)?.start), ended = cycle(start || last), end = ended?.end;
    if (!ended || end > last) return null;
    const from = cycle(before(ended.start))?.start || ended.start;
    const rows = Array.isArray(packet.syncEvidence) ? packet.syncEvidence : [], proven = row => row?.syncEvidence === 'proven';
    const chequing = rows.filter(row => ['chequing-a', 'chequing-b'].includes(row?.id) && proven(row));
    const cards = rows.filter(row => row?.role === 'revolving-credit' && proven(row)
      && packet.transactions?.some(tx => tx?.atlasAccountId === row.id && tx.date >= from && tx.date <= end));
    const unread = [...chequing, ...cards].some(row => row.transactionSyncDay <= end) || (!chequing.length && asOf === end);
    if (!unread) return null;
    // A reading of the new period is dated back whole: a list that says it was read later would leave some of its rows out.
    const window = packet.transactionWindow, dated = asOf === end ? packet : { ...packet, observationAsOf: end, coverageThrough: end,
      transactions: packet.transactions?.filter(tx => tx?.date <= end), ...(window?.endDate > end ? { transactionWindow: { ...window, endDate: end } } : {}) };
    return { ...d, meta: { ...d.meta, asOf: end }, liveOverlay: { ...live, paydayViewAsOf: undefined, currentPeriodActuals: dated } };
  };
  // Figures without the saved pay periods: the server has not been able to read them since it started (scripts/period-history-read.js).
  StackBlocks.periodsMissing = d => d?.liveOverlay?.applied === true && d.periodHistoryStatus?.status === 'unavailable'
    && d.periodHistoryStatus.reason !== 'history-held' && !d.periodHistory;
  const instant = value => (typeof value === 'string' && value.includes('T') && Number.isFinite(Date.parse(value))
    && typeof Forecast !== 'undefined' && Forecast.financialDate(value) ? value : null);
  // The household's day of an instant, right also on a phone with old time tables (app.js, #2562).
  const dayOf = value => (typeof householdDayOf === 'function' ? householdDayOf(value) : Forecast.financialDate(value));
  // A period between a kept reading's own and the calendar's was never observed (calendarPeriodRecommendation).
  const skipped = (view, held) => view.start > held.priorStart && view.start < held.cycle.start;
  // Of the running and the coming periods of a reading, those the page gives no Surplus for although Forecast has one, and whether that is
  // for want of the saved periods. The assistant's packet asks it, so that it never says a figure the page leaves out (assistant-packet.js).
  StackBlocks.unshown = (data, list) => {
    const d = onPayday(data), missing = StackBlocks.periodsMissing(d), held = heldPayday(d, list);
    const running = d?.liveOverlay?.paydayViewAsOf || list.find(view => view.role === 'active')?.start;
    return list.filter(view => (missing && view.start <= running) || (held && skipped(view, held)))
      .map(view => ({ start: view.start, periodsMissing: missing && view.start <= running }));
  };
  // The time the page prints for a reading, for the phone's widget (scripts/widget.js).
  StackBlocks.updatedInstant = d => updatedInstant(d);
  // The reorderable stacks' order rule (below), readable by tests without a page.
  StackBlocks.orderOf = (defaults, saved) => orderOf(defaults, saved);
  if (typeof window !== 'undefined') window.StackBlocks = StackBlocks;

  // Every request is the Stack page. A script host with no document (a test harness) only defines StackBlocks.
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  // Start-up fail-safe: the class and the stylesheets are applied only after every formatter and helper below is
  // set up (applyChrome, just before the App hook), so a throw during set-up shows the retry state.

  const shortDate = new Intl.DateTimeFormat('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const dayLabel = iso => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(iso)
    ? shortDate.format(new Date(iso + 'T12:00:00Z')) : '');

  const views = () => (state.recommendation && Array.isArray(state.recommendation.payPeriodViews)
    ? state.recommendation.payPeriodViews.filter(v => v && typeof v.start === 'string') : []);
  const keyOf = view => view.start;
  const currentKey = (list = views()) => state.heldPaydayKey || list.find(v => v.role === 'active')?.start;
  // #2721. On a page left open over midnight on payday the labels go over to the period the household's day (app.js) is in. Only they do: every
  // figure stays the one of the reading, and so does the period that is shown.
  function todayKey(list = views()) {
    const key = currentKey(list), day = today();
    const over = day && state.arrivedOn && day > state.arrivedOn && list.some(v => keyOf(v) === key && v.end < day);
    return (over && list.find(v => v.start <= day && day <= v.end)?.start) || key;
  }
  // A completed period whose saved close could not be read (Forecast's savedHistoryUnavailable marker, and no saved
  // close) is a rebuild from today's plan, not the period. The Stack page prints no figure for it, never that rebuild
  // (it would read one way on a first load and another after the saved close loads): the shell hands every block and chip
  // the period's identity only, so each prints its unpublished form (a dash or nothing, F8). The classic page withholds
  // on the same marker (plan.js budgetSavedHistoryUnavailableHtml). Nothing is computed here; no explanatory text (owner).
  const HISTORY_IDENTITY_KEYS = ['id', 'label', 'rangeLabel', 'start', 'end', 'role', 'timelineRole', 'lookback', 'evidenceState',
    'savedHistoryUnavailable'];
  const historyUnavailable = view => !!view && (view.timelineRole === 'past' || view.lookback === true) && !view.capturedClose
    && !!view.savedHistoryUnavailable && view.savedHistoryUnavailable.status === 'unavailable';
  // The one figure a failed archive read does not take: a past period's surplus that Forecast published from a posted,
  // qualified payday transfer (basis posted-payday-transfer, dated by that transfer). It never came from the archive or
  // from today's plan, so the failed read cannot make it a rebuild. A reconstruction or a recorded snapshot is not it and
  // stays unavailable. Forecast's own object is passed on unchanged; nothing is computed here.
  const provedSurplus = view => {
    const surplus = view && view.stackSummary && view.stackSummary.surplus;
    return surplus && surplus.basis === 'posted-payday-transfer' && surplus.projected === false && surplus.trust === 'calculated'
      && surplusOf(view) !== null && /^\d{4}-\d{2}-\d{2}$/.test(surplus.asOf || '')
      ? surplus : null;
  };
  function withholdUnavailableHistory(recommendation) {
    const list = recommendation && Array.isArray(recommendation.payPeriodViews) ? recommendation.payPeriodViews : null;
    if (!list || !list.some(historyUnavailable)) return recommendation;
    return Object.assign({}, recommendation, { payPeriodViews: list.map(view => {
      if (!historyUnavailable(view)) return view;
      const identity = Object.fromEntries(HISTORY_IDENTITY_KEYS.filter(key => Object.prototype.hasOwnProperty.call(view, key)).map(key => [key, view[key]]));
      const kept = view.savedHistoryUnavailable.reason === 'history-held' ? null : provedSurplus(view);
      return kept ? { ...identity, stackSummary: { surplus: kept } } : identity;
    }) });
  }
  // The server has figures but has not read the saved periods since it started (#2797). What a bill cost beyond what its saved period took
  // then comes off nowhere, so the running period's Surplus could be too high: it has a dash like the finished ones beside it, until the
  // saved periods are there. An archive that is on hold, or that there is none of, is no such wait.
  const SURPLUS_LINES = ['terms', 'deductions', 'budgetReserve', 'unassignedPayments', 'basis', 'incomeBasis', 'projected'];
  function withholdRunning(data, recommendation) {
    if (!StackBlocks.periodsMissing(data) || !Array.isArray(recommendation?.payPeriodViews)) return recommendation;
    return { ...recommendation, payPeriodViews: recommendation.payPeriodViews.map(view => {
      if (view?.role !== 'active' || view.capturedClose || !view.stackSummary?.surplus) return view;
      // Its lines stay; the figure, and an estimate that would stand in for it, do not.
      const lines = Object.fromEntries(Object.entries(view.stackSummary.surplus).filter(([key]) => SURPLUS_LINES.includes(key)));
      return { ...view, stackSummary: { ...view.stackSummary, surplus: { ...lines, amount: null, trust: 'unavailable' } } };
    }) };
  }
  // The server holds no picture at all: what Forecast has then is the plan alone, run on from its old opening date. No period shows a
  // figure from it. A finished period with a saved close shows that close, as Forecast itself reads it on an ordinary page: asked again for today,
  // without an overlay. Every other period has a dash: a row saved while it ran is older than its last reading.
  function withholdPlanOnly(data, recommendation, periods) {
    const live = data?.liveOverlay;
    if (live?.applied !== false || live.operatingPlan !== 'unavailable' || !Array.isArray(recommendation?.payPeriodViews)) return recommendation;
    // Only the server's explicit cold-shell calendar is a new timeline
    // identity, not bank evidence. Dated refusals and direct plan-only reads
    // keep their existing period identities.
    const calendarDay = typeof live.calendarAsOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(live.calendarAsOf) ? live.calendarAsOf : null;
    let calendar = null;
    try { if (calendarDay) calendar = Forecast.spendingCycle(data.plan, calendarDay); } catch (_) { /* no current calendar proof */ }
    const day = calendarDay || dayOf(new Date().toISOString()), bare = { ...data, meta: { ...data.meta, asOf: day } };
    delete bare.liveOverlay;
    const saved = Array.isArray(data.periodHistory) && data.periodHistory.length && day >= data.meta?.asOf ? withholdUnavailableHistory(Forecast.recommend(data.plan, day,
      Forecast.budgetRecommendInputs(bare, { periods, settlementEvidence: null })))?.payPeriodViews || [] : [];
    const active = recommendation.payPeriodViews.find(v => v.role === 'active');
    if (calendarDay && !calendar || calendar && (active?.start !== calendar.start || active.end !== calendar.end)) {
      // Include the old buttons AND today's real calendar windows. A prior
      // saved close keeps its own evidence; every other button is identity
      // only. No old active/future role survives under a new calendar day.
      const original = recommendation.payPeriodViews;
      const windows = calendar ? [calendar] : [];
      if (calendar) {
        const next = calendar.nextPayday && Forecast.spendingCycle(data.plan, calendar.nextPayday);
        if (next && next.start > calendar.start) windows.push(next);
        let cursor = calendar.start;
        for (let i = 0; i < 6; i++) {
          const prior = Forecast.spendingCycle(data.plan, Forecast.addDays(cursor, -1));
          if (!prior || !prior.start || prior.start >= cursor) break;
          windows.push(prior); cursor = prior.start;
        }
      }
      const rows = new Map();
      const empty = (row, kept = []) => Object.fromEntries(Object.keys(row || {}).map(key => [key, kept.includes(key) ? row[key] : null]));
      const roleOf = v => calendar && v.start === calendar.start ? 'active' : v.end < (calendar?.start || calendarDay) ? 'past' : 'future';
      for (const view of [...original, ...windows, ...saved.filter(v => v?.capturedClose || provedSurplus(v))]) {
        if (!view || typeof view.start !== 'string' || typeof view.end !== 'string') continue;
        const role = roleOf(view), timelineRole = role === 'active' ? 'current' : role;
        const proved = [view, ...saved, ...original].find(v => v?.start === view.start && v.end === view.end
          && role === 'past' && (v.capturedClose || provedSurplus(v)));
        if (proved) rows.set(view.start, { ...proved, role, timelineRole, lookback: true });
        else rows.set(view.start, { ...empty(view, HISTORY_IDENTITY_KEYS), id: view.id || [role, view.start].join(':'),
          start: view.start, end: view.end, role, timelineRole, lookback: role === 'past', operatingPlanUnavailable: true,
          stackSummary: { ...empty(view.stackSummary), surplus: { amount: null, terms: null, trust: 'unavailable', projected: false } } });
      }
      return { ...recommendation, payPeriodViews: [...rows.values()].sort((a,b) => a.start.localeCompare(b.start)) };
    }
    return { ...recommendation, payPeriodViews: recommendation.payPeriodViews.map(view => {
      if (view.capturedClose || provedSurplus(view)) return view;
      const row = saved.find(other => other?.start === view.start && other.end === view.end);
      if (row?.capturedClose) return view.role === 'active' ? { ...row, role: view.role, timelineRole: view.timelineRole } : row;
      if (surplusOf(view) === null) return view;
      const empty = (row, kept = []) => Object.fromEntries(Object.keys(row).map(key => [key, kept.includes(key) ? row[key] : null]));
      return { ...empty(view, HISTORY_IDENTITY_KEYS),
        stackSummary: { ...empty(view.stackSummary), surplus: { amount: null, terms: null, trust: 'unavailable', projected: false } } };
    }) };
  }
  const surplusOf = (view, canonical = false) => {
    const s = view && view.stackSummary && (canonical ? view.stackSummary.surplus : view.stackSummary.finishedPendingSurplus || view.stackSummary.surplus);
    return s && typeof s.amount === 'number' && Number.isFinite(s.amount) ? s.amount : null;
  };

  // The time beside the refresh icon: when the reading on the page was made (2026-12-29), the overlay's own or a retained refresh's
  // complete observation (retainedRefresh.observedAt), never a failed attempt's time. The bank's last successful sync stands there
  // instead when it is of an earlier day: this line alone says that the bank's figures are older than the reading (OD-3, OD-025).
  // Formatted by app.js formatCompleteRefreshTime. Dates only: no banner (owner, 2026-11-20).
  // A refused check does not move the bank evidence date, and it does not stop the calendar: the pay period rolls on
  // the household's own payday schedule, however many paydays the old evidence is behind (owner, OD-092). The server's
  // attempt time only locates the calendar's current period (Forecast.spendingCycle); it cannot promote the old
  // Forecast's projection to that period's observed figures. Returns the attempt's day and that period, or null.
  function heldPayday(data, list) {
    const retained = data?.liveOverlay?.retainedRefresh;
    const stamp = retained?.attempt?.attemptedAt;
    const attemptedAt = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(stamp || '') ? instant(stamp) : null;
    const observedAt = instant(retained?.observedAt);
    if (data?.liveOverlay?.applied !== true || retained?.attempt?.qualified !== false
      || retained.asOf !== data.meta?.asOf || !attemptedAt || !observedAt || Date.parse(attemptedAt) <= Date.parse(observedAt)) return null;
    const day = dayOf(attemptedAt);
    const prior = Forecast.spendingCycle(data.plan, retained.asOf);
    const current = Forecast.spendingCycle(data.plan, day);
    const active = list.find(v => v.role === 'active');
    if (!active || !prior || !current || prior.start !== active.start || prior.end !== active.end
      || current.start < prior.nextPayday) return null;
    return { day, cycle: current, priorStart: prior.start };
  }
  // What only the period that is running may own: the cash of today and what it covers, funding, a sweep, a close still to come.
  const RUNNING_KEYS = ['fromTodayFunding', 'paydaySchedule', 'paydaySweep', 'paydaySweepTrust', 'cardPurchaseCoverage', 'cardReserveShortfall',
    'operatingCashExplanation', 'billsAccountPeriodBalance', 'opening', 'openingAsOf',
    'openingSource', 'openingTrust', 'openingBasis', 'liveCurrentBalance', 'currentBalance', 'incomeAdded', 'plannedPeriodClose',
    'plannedPeriodCloseTrust', 'plannedPeriodCloseTerms', 'plannedPeriodCloseReason', 'extraDebt', 'firstCard', 'otherCards',
    'afterDebtRepayment', 'bigPurchases', 'afterBigPurchases', 'projectedEnding', 'leftover', 'cashNote', 'spendingCycleLabel'];
  // And whatever Forecast observed of the Bills account at the payday, or posted there.
  const ofRunning = key => RUNNING_KEYS.includes(key) || key.startsWith('paydayBoundary') || key.startsWith('posted');
  const RUNNING_STACKS = ['cashAssessment', 'savings', 'savingsAtBalance', 'billsAccount', 'budgetEstimate'];
  // What a finished view says of the period itself, and of its bills nobody has seen paid.
  const ENDED_KEYS = [...HISTORY_IDENTITY_KEYS.filter(key => key !== 'savedHistoryUnavailable'), 'timelineOffset', 'remainingBills', 'unconfirmedBills', 'unconfirmedBillsTrust'];
  // A period that has ended while its last reading could not finish it keeps the Surplus that reading showed while it ran, together with every
  // line it is made of: one view, so they add up. It loses what only a running period owns. `finished` is Forecast's own view of it, if there is one.
  function endedPeriod(ran, finished) {
    const only = (row, test) => Object.fromEntries(Object.entries(row || {}).filter(([key]) => test(key)));
    const spent = rows => (Array.isArray(rows) ? rows.map(row => row && { ...row, remaining: null, overspend: null }) : rows);
    // A bill with the same amount and payment in both: the finished view's own row, with its words for a bill that is over.
    const over = finished && !finished.capturedClose ? finished : null, same = (a, b) => ['id', 'date', 'amount', 'planned', 'actual'].every(key => (a?.[key] || 0) === (b?.[key] || 0));
    const bills = over && Array.isArray(ran.bills) ? ran.bills.map(row => over.bills?.find(other => same(row, other)) || row) : ran.bills;
    const stacks = only(ran.stackSummary, key => !RUNNING_STACKS.includes(key));
    if (stacks.budgetRows) stacks.budgetRows = spent(stacks.budgetRows);
    return { ...only(ran, key => !ofRunning(key)), openingKnown: false, role: 'past', timelineRole: 'past', householdBudget: spent(ran.householdBudget),
      ...only(over, key => ENDED_KEYS.includes(key)), bills, stackSummary: stacks };
  }
  // #2557. What a finished period shows before a reading from after its last day is not its last word: it is tagged no stronger than estimated,
  // with the day of its reading. The page prints no note of it (the owner wants none there), and its lines stay.
  function untilRead(view, day) {
    const surplus = view.stackSummary?.surplus;
    return surplusOf(view) === null || surplus.basis === 'last-recorded-snapshot' ? view
      : { ...view, stackSummary: { ...view.stackSummary, surplus: { ...surplus, trust: 'estimated', basis: 'last-reading', asOf: day } } };
  }
  // One bank reading gives one answer until a newer one comes. A kept reading of the old period's last day is read for the new period's first
  // day, whatever day the page is opened, exactly as the server reads it on the payday itself (liveOverlay.paydayViewAsOf).
  function onPayday(data) {
    const overlay = data?.liveOverlay, prior = overlay?.retainedRefresh && !overlay.paydayViewAsOf ? Forecast.spendingCycle(data.plan, data.meta?.asOf) : null;
    const held = prior && heldPayday(data, [{ ...prior, role: 'active' }]);
    return held && held.cycle.start === prior.nextPayday && data.meta.asOf === prior.end
      ? { ...data, liveOverlay: { ...overlay, paydayViewAsOf: held.cycle.start } } : data;
  }
  // The recommendation with the calendar's current period in place of the one the old evidence called active. That period
  // is Forecast's own plan-only reading for the attempt's day (no overlay: no balance, actual or card evidence), so it
  // carries the scheduled lines and the stacks the plan alone supports, and every evidence-dependent amount stays
  // unavailable. The old period keeps its dated figures as history; a period skipped between the two was never observed,
  // so it keeps its identity only. Null when Forecast does not publish that period (the old page then stays).
  // The plan's balances are the old evidence's (an opening, a current balance and what follows from them), so the new
  // period carries none of them: they read as unavailable, never as this period's observation.
  const OLD_BALANCE_KEYS = ['opening', 'openingAsOf', 'openingSource', 'paydayBoundaryOpening', 'liveCurrentBalance', 'currentBalance',
    'available', 'afterRemainingBills', 'afterBills', 'afterHouseholdBudget', 'balanceAfterDeductions', 'predictedEndingBalance',
    'predictedEndingBalanceIdentity', 'predictedEndingBalanceTerms', 'afterDebtRepayment', 'afterBigPurchases', 'projectedEnding',
    'leftover', 'cashNote'];
  function withoutOldBalances(view) {
    const out = { ...view, openingKnown: false };
    for (const key of OLD_BALANCE_KEYS) delete out[key];
    return out;
  }
  function calendarPeriodRecommendation(data, recommendation, held, periods) {
    const bare = { ...data, meta: { ...data.meta, asOf: held.day } };
    delete bare.liveOverlay;
    const fresh = serverAnswer(bare, periods, null)
      || Forecast.recommend(data.plan, held.day, Forecast.budgetRecommendInputs(bare, { periods, settlementEvidence: null }));
    // An older reading cannot finish the old period, but it did show the next one: its own view of that stands before the plan's.
    const own = held.cycle.start === Forecast.spendingCycle(data.plan, data.meta.asOf).nextPayday
      && recommendation.payPeriodViews.find(v => v.role === 'future' && v.start === held.cycle.start && v.end === held.cycle.end && surplusOf(v) !== null);
    const view = own ? { ...own, role: 'active', timelineRole: 'current' }
      : fresh?.payPeriodViews?.find(v => v && v.start === held.cycle.start && v.end === held.cycle.end);
    if (!view) return null;
    const identity = v => Object.fromEntries(HISTORY_IDENTITY_KEYS.filter(key => Object.prototype.hasOwnProperty.call(v, key))
      .map(key => [key, v[key]]));
    const rows = [];
    for (const v of recommendation.payPeriodViews) {
      if (v.start === held.cycle.start) continue;
      if (v.start === held.priorStart) rows.push(untilRead(endedPeriod(v), data.meta.asOf));
      else if (skipped(v, held)) rows.push({ ...identity(v), role: 'past', timelineRole: 'past' });
      else rows.push(v);
    }
    rows.push(withoutOldBalances(view));
    rows.sort((x, y) => (x.start < y.start ? -1 : x.start > y.start ? 1 : 0));
    return { ...recommendation, payPeriodViews: rows };
  }

  function updatedInstant(d) {
    const overlay = d && d.liveOverlay;
    const syncAt = overlay && overlay.applied === true && overlay.currentPeriodActuals
      ? instant(overlay.currentPeriodActuals.lastSuccessfulSyncAt) : null;
    if (overlay?.scopedCardRefresh === true && overlay.applied === true) {
      const acceptedAt = instant(overlay.fetchedAt);
      if (acceptedAt) return acceptedAt;
    }
    const readAt = overlay && instant(overlay.retainedRefresh ? overlay.retainedRefresh.observedAt : overlay.fetchedAt);
    if (syncAt) return readAt && dayOf(readAt) === dayOf(syncAt) ? readAt : syncAt;
    return overlay && overlay.retainedRefresh ? readAt : null;
  }
  // The same instant, said simply (owner, Dale, 2026-11-20: "as of Nov 20 3am"): the date and the hour in the
  // household's time zone, the same zone as app.js formatCompleteRefreshTime, with minutes only when they are not on the
  // hour. Nothing when no instant is published.
  const AS_OF_ZONE = 'America/Vancouver';
  function lastUpdated(d) {
    const at = updatedInstant(d);
    if (!at) return '';
    const when = new Date(at), old = typeof oldTablesZone === 'function' ? oldTablesZone(when) : null;
    const say = parts => new Intl.DateTimeFormat('en-CA', { timeZone: AS_OF_ZONE, ...parts, ...old }).format(when);
    const onTheHour = Number(say({ minute: 'numeric' })) === 0;
    // Today is the page's own (app.js); without it the date is printed.
    const isToday = typeof householdDayNow === 'function' && typeof householdDayOf === 'function' && householdDayNow() !== null && householdDayOf(when) === householdDayNow();
    return (isToday ? 'Today' : say({ month: 'short', day: 'numeric' })) + ', ' + say(onTheHour ? { hour: 'numeric' } : { hour: 'numeric', minute: '2-digit' });
  }

  function timelineHtml(hideCash, list = views(), now = todayKey(list)) {
    const chips = list.map(view => {
      const key = keyOf(view), published = view.stackSummary?.surplus;
      const estimate = view.role === 'active' && !view.capturedClose && !view.lookback
        && published?.amount === null && Number.isFinite(published.planningEstimate?.amount);
      const surplus = estimate ? published.planningEstimate : published;
      const amount = estimate ? surplus.amount : surplusOf(view);
      const trust = view.stackSummary?.finishedPendingSurplus?.trust || surplus?.trust;
      const printed = amount == null ? '' : StackBlocks.money(amount, { signed: true }), neg = printed.startsWith('\u2212'); // $0 has no sign and no colour
      const risk = !hideCash && !view.lookback && !view.capturedClose
        && ['shortfall', 'temporary'].includes(view.stackSummary?.cashAssessment?.status);
      const warning = risk ? '<span class="stack-chip-gap" role="img" aria-label="Cash shortfall">!</span>' : '';
      const current = key === now;
      // Owner direction (Dale, 2026-11-20 walk): no dashed or dotted outline on a future period; every chip has the
      // design's plain fill. A period with no published surplus shows a dash (F8), never $0 and never a blank, in the
      // same type as every other figure (owner decision, Dale, 2026-11-23: no estimate styling).
      const value = amount == null
        ? '<span class="stack-chip-value" data-stack-chip-amount role="img" aria-label="not available">\u2014</span>'
        // CORE1-r3: one Surplus figure, one home. The chip prints the published figure in the Surplus row's own format
        // (stack-waterfall.js exactMoney: whole dollars), so the selected chip reads exactly what the row reads.
        : `<span class="stack-chip-value${neg ? ' is-neg' : ''}${StackBlocks.estClass(trust, view)}" data-stack-chip-amount>${esc(printed)}</span>`;
      return `<button class="stack-chip${neg ? ' is-neg' : ''}${current ? ' is-now' : ''}" type="button"`
        + ` data-stack-period="${esc(key)}" aria-pressed="${key === state.selectedPeriodKey}"`
        + `${current ? ' aria-current="date"' : ''}>`
        + `<span class="stack-chip-date">${esc(dayLabel(view.start))}${warning}</span>`
        + value
        + '</button>';
    }).join('');
    return `<div class="stack-chips" data-stack-chips>${chips}</div>`;
  }

  // The design's period chip (owner, Dale, 2026-11-20: "Follow the design"): "This pay period" on the current period,
  // "Last pay period" on the one before it, "Past" on earlier ones. A future period shows no chip (owner: no
  // "Projected" word). The order is Forecast's own list of periods.
  function periodChip(view, list = views(), key = todayKey(list)) {
    const i = list.indexOf(view), now = list.findIndex(v => keyOf(v) === key);
    if (keyOf(view) === key) return 'This pay period';
    if (now < 0 || i < 0 || i > now || view.timelineRole === 'future' || view.evidenceState === 'projected') return '';
    return i === now - 1 ? 'Last pay period' : 'Past';
  }
  function periodHeadHtml(list = views(), now = todayKey(list)) {
    const view = list.find(v => keyOf(v) === state.selectedPeriodKey);
    if (!view) return '';
    const chip = periodChip(view, list, now);
    return `<h2 class="stack-period-range">${esc(rangeLabel(view))}</h2>`
      + (chip ? `<span class="stack-period-chip" data-stack-period-now${chip === 'This pay period' && keyOf(view) === currentKey() ? ' data-stack-current-label' : ''}>${esc(chip)}</span>` : '');
  }

  function context() {
    return { data: state.data, plan: state.data && state.data.plan, recommendation: state.recommendation,
      selectedPeriodKey: state.selectedPeriodKey, Forecast: typeof Forecast !== 'undefined' ? Forecast : null };
  }

  // Read-only, for the figures page capture (scripts/figures-page-capture.js): the context the shell hands every block, built
  // fresh from the state it holds. It sets nothing and draws nothing.
  StackBlocks.context = context;

  function mount() {
    let el = document.getElementById('stack-root');
    if (el) return el;
    el = document.createElement('main');
    el.id = 'stack-root';
    el.className = 'stack-root';
    // The top (owner, Dale, 2026-12-29: "streamline the top"): one line with the refresh icon and its time, and at the right "Now" while
    // the current period is not the one shown. The title is there for a screen reader only. The site's own header bar is hidden
    // on the Stack page (stack.css). The cash details behind a round "i" are gone (Dale, 2026-12-29: "i dont need whatever this
    // thing does").
    el.innerHTML = '<header class="stack-top"><h1>Budget</h1>'
      + '<button type="button" class="stack-refresh" data-stack-refresh aria-label="Refresh">'
      + '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M19 9a7 7 0 1 0 0 6M19 4v5h-5"'
      + ' fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>'
      + '<span class="stack-when"><span class="stack-said" data-stack-said></span><span class="stack-updated" data-stack-updated></span></span>'
      + '<button class="stack-now" type="button" data-stack-now hidden>Now</button></header>'
      // What the top line says of a refresh, for whoever has scrolled past it: a thin line at the edge of the screen (drawTime).
      + '<i class="stack-edge" data-stack-edge aria-hidden="true"></i>'
      + '<p class="stack-refresh-status" data-stack-refresh-status role="status"></p>'
      + '<p class="stack-payday-marker" data-stack-payday-marker role="status"></p>'
      + '<div class="stack-pile" data-stack-pile><section class="stack-block stack-tl" data-stack-block="timeline"'
      + ' aria-label="Pay periods"></section>'
      // The waterfall sits under the shell's period header (range and when-label) in one white block; the block
      // renders only its own content into the div. Cards and credit render into their own sections.
      + '<section class="stack-block stack-wf-block"><header class="stack-period-head" data-stack-period-head></header>'
      + '<div data-stack-block="waterfall"></div></section>'
      + '<section class="stack-block stack-bare" data-stack-block="cards"></section>'
      + '<section class="stack-block stack-bare" data-stack-block="credit"></section></div>'
      // The sheet is an overlay, outside the pile.
      + '<div class="stack-overlay" data-stack-block="sheet"></div>';
    (document.querySelector('.wrap') || document.body).appendChild(el);
    el.addEventListener('click', event => {
      // Refresh: the page's one refresh control (app.js, single-flight, the same load as before), pressed on the
      // household's behalf; the Stack page adds no refresh of its own.
      // While a newer Atlas waits, the same tap loads that instead (app.js).
      if (event.target.closest('[data-stack-refresh]')) {
        if (typeof loadNewerAtlas === 'function' && loadNewerAtlas()) return;
        const manual = document.querySelector('[data-manual-refresh]');
        if (manual && !manual.disabled) manual.click();
        return;
      }
      // The amounts in a card's head. The head around them must not take the same tap as its own.
      const turn = event.target.closest('[data-stack-turn]');
      if (turn) { event.preventDefault(); turnAmounts(turn); return; }
      const chip = event.target.closest('[data-stack-period]');
      const now = event.target.closest('[data-stack-now]');
      const key = chip ? chip.getAttribute('data-stack-period') : now ? todayKey() : null;
      if (!key) return;
      const changing = key !== state.selectedPeriodKey;
      const motion = changing && periodMotion(el, key);
      centre = true;
      // A pressed period chip is the household's choice and survives the swap from the cold shell to live data; the
      // "now" control goes back to following today.
      state.chose = !!chip;
      returnTo = null;
      // Kept for a reload unless the page opens there by itself: the current period is a choice too while a saved close is shown.
      visit({ period: key !== currentKey() || state.savedBudgetClose ? key : undefined });
      if (key !== state.selectedPeriodKey) state.selectedPeriodKey = key;
      renderAll(changing, motion);
      const pressed = el.querySelector(`[data-stack-period="${CSS.escape(key)}"]`);
      if (pressed && document.activeElement !== pressed) pressed.focus({ preventScroll: true });
      if (pressed && motion) motion();
    });
    el.addEventListener('scroll', () => showNow(el), true); // the row of periods
    // "Today" stays true on a page that is left open over midnight, or comes back from the background the next morning.
    const readTime = () => { if (state.ready && !document.hidden) { drawTime(el); drawDay(el); } };
    document.addEventListener?.('visibilitychange', readTime);
    if (typeof setInterval === 'function') setInterval(readTime, 60000);
    if (typeof refreshTold === 'function') refreshTold = () => { if (state.ready && !failed) drawTime(el); };
    window.addEventListener?.('scroll', () => drawEdge(el), { passive: true });
    el.addEventListener('click', slideCard, true); // before the Credit card's own listener changes it
    return el;
  }

  const savedShown = () => (state.savedBudgetClose?.start === state.selectedPeriodKey ? state.savedBudgetClose : null);
  function drawTime(el) {
    const line = el.querySelector('[data-stack-updated]'), text = savedShown() ? '' : lastUpdated(state.data);
    if (line && line.textContent !== text) line.textContent = text;
    // The same line says that a refresh is under way, or that it brought nothing: then the time is that of older figures.
    const says = typeof refreshSays === 'undefined' ? null : refreshSays, said = el.querySelector('[data-stack-said]');
    // A retained browser reading also carries the refused provider attempt when the tab is reopened or returned to.
    // Keep the existing small sign beside the earlier time even though no refresh is running in this tab. Only a
    // dated, explicitly unqualified later provider check proves this; a retained picture alone does not.
    const retained = state.data?.liveOverlay?.retainedRefresh, attempt = retained?.attempt;
    const checked = instant(attempt?.checkedAt), observed = instant(retained?.observedAt);
    const refused = !!text && attempt?.source === 'provider' && attempt.qualified === false
      && checked && observed && Date.parse(checked) > Date.parse(observed);
    const newer = typeof newerWaits !== 'undefined' && newerWaits, word = says === 'failed' ? 'Not updated' : says ? 'Updating' : newer ? 'New version' : refused ? 'Not updated' : '', words = word && text ? word + ' \u00b7' : word;
    if (said && said.textContent !== words) said.textContent = words;
    if (said) said.className = says === 'updating' && text ? 'stack-said is-turning' : 'stack-said'; // the turning arrow says it too
    const arrow = el.querySelector('[data-stack-refresh]');
    if (arrow) {
      arrow.className = newer ? 'stack-refresh has-newer' : 'stack-refresh';
      arrow.setAttribute('aria-label', newer ? 'Load the new version of Atlas' : 'Refresh');
    }
    if (says !== edgeFor) { edgeFor = says; edgeSeen = false; }
    drawEdge(el);
  }
  // The line at the edge is there only while the top line cannot be seen. That a refresh failed it says until the top line was seen.
  let edgeFor = null, edgeSeen = false;
  function drawEdge(el) {
    const edge = el.querySelector('[data-stack-edge]');
    if (!edge) return;
    const inView = !!edgeFor && el.querySelector('.stack-top').getBoundingClientRect().bottom > edge.getBoundingClientRect().top + 30;
    if (inView) edgeSeen = true;
    const shows = edgeFor && !inView && !(edgeFor === 'failed' && edgeSeen);
    edge.className = shows ? 'stack-edge is-' + edgeFor : 'stack-edge';
  }
  // The same minute reads the day: on payday the labels go over to the new period (todayKey), nothing else is drawn again.
  function drawDay(el) {
    const key = todayKey(), marked = el.querySelector('[data-stack-period][aria-current]');
    if (!marked || marked.getAttribute('data-stack-period') === key) return;
    for (const chip of el.querySelectorAll('[data-stack-period]')) {
      const on = chip.getAttribute('data-stack-period') === key;
      chip.classList.toggle('is-now', on);
      if (on) chip.setAttribute('aria-current', 'date');
      else chip.removeAttribute('aria-current');
    }
    el.querySelector('[data-stack-period-head]').innerHTML = periodHeadHtml();
    showNow(el);
  }
  // "Now" is there only while it has something to do: another period is shown, or the current one is scrolled out of its row.
  function showNow(el, key = todayKey()) {
    const now = el.querySelector('[data-stack-now]');
    if (!now) return;
    if (!key || key !== state.selectedPeriodKey) { now.hidden = !key; return; }
    const row = el.querySelector('[data-stack-chips]')?.getBoundingClientRect?.();
    const chip = key && el.querySelector('[data-stack-period][aria-current]')?.getBoundingClientRect?.();
    now.hidden = !(row?.width && chip && (chip.left < row.left || chip.right > row.right));
  }

  // Where the chip row sits (owner, Dale, 2026-11-20: the current period was off-screen). Until the household scrolls
  // the row themselves, every render centres the selected chip, so periods that arrive later (older history, a
  // refresh) cannot push it out of view; so do a tap on a chip and "Now". Once they have scrolled, a re-render keeps
  // the same chip at the same place, never the same raw offset (an offset shows other periods once the list grows).
  // Layout positions, not figures. Measured from the rendered boxes, so it holds before and after the fonts and
  // stylesheets arrive; each of those re-centres too while the row is still the page's to place.
  let centre = true, userScrolled = false, gliding = null;
  function chipRow() { return document.querySelector('#stack-root [data-stack-chips]'); }
  // Only the decorative bars move on selection, not the answers. They start from the preceding fill and play
  // on the newly drawn bars as transforms, not layout-changing widths. All figures stand at full opacity at once.
  const barFills = '.sc-bar i, .stack-credit-bar i';
  const fillKey = fill => fill.closest('[data-stack-card]')?.dataset.stackCard || 'credit';
  const mayMove = el => !!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches && typeof el.animate === 'function';
  function periodMotion(el, key) {
    if (!mayMove(el)) return null;
    const original = chipRow(), before = original?.scrollLeft;
    // A still-identical timeline has the same geometry after an answer is selected. Read the destination
    // from the already laid-out row, before replacing all the cards; centring it need not lay them out twice.
    const chip = original?.querySelector('[data-stack-period="' + CSS.escape(key) + '"]');
    const rowBox = original?.getBoundingClientRect(), chipBox = chip?.getBoundingClientRect();
    const destination = rowBox?.width && chipBox ? before + chipBox.left + chipBox.width / 2 - rowBox.left - rowBox.width / 2 : null;
    const widths = new Map([...el.querySelectorAll(barFills)].map(fill => [fillKey(fill), fill.style.width]));
    let early = false;
    const move = () => {
      const row = chipRow();
      if (!early && row && row.scrollTo && before != null && before !== row.scrollLeft) {
        const left = row.scrollLeft;
        gliding = row;
        row.scrollLeft = before;
        row.scrollTo({ left, behavior: 'smooth' });
      }
      for (const fill of el.querySelectorAll(barFills)) {
        const old = widths.get(fillKey(fill)), next = fill.style.width;
        if (!old || !next || old === next || !old.endsWith('%') || !next.endsWith('%')) continue;
        const from = Number.parseFloat(old), to = Number.parseFloat(next);
        if (!Number.isFinite(from) || !Number.isFinite(to) || to <= 0) continue;
        fill.animate([{ transformOrigin: 'left center', transform: 'scaleX(' + (from / to) + ')' },
          { transformOrigin: 'left center', transform: 'none' }], { duration: 140, easing: 'ease-out' });
      }
    };
    move.centreEarly = row => {
      if (row !== original || !row?.scrollTo || !Number.isFinite(destination)) return false;
      early = true;
      centre = false;
      gliding = row;
      row.scrollTo({ left: destination, behavior: 'smooth' });
      requestAnimationFrame(() => { if (gliding === row) gliding = null; });
      return true;
    };
    return move;
  }
  // Opening and closing a card. Not left to the stylesheet: that needs interpolate-size, which iPhone Safari lacks. The
  // card itself still opens and closes at once, with its final text; only its height, the size and place of what its head
  // shows and the fade of its rows are played afterwards, from what was on screen at the press, so a press in
  // mid-movement turns round there. Nothing stays on the card when it ends, and nothing here runs before the first press.
  const slides = new WeakMap();
  const isOpen = card => card.matches('[open], .is-open');
  const HEAD_PARTS = '.sc-t, .sc-s, .sc-f, .sc-go, .sc-bar, .sc-payday-check, .stack-credit-title, .stack-credit-figure, .stack-credit-go, .stack-credit-bar';
  // Where a part of the head stands on its card, as seen: a text by its first line, whose height says how large it is
  // whatever moves it; a bar by its foot and the round button by its middle, never scaled.
  function seen(own, node) {
    const box = node.getBoundingClientRect();
    if (node.matches('.sc-bar, .stack-credit-bar')) return { x: box.left - own.left, y: box.bottom - own.top, size: 1, box };
    if (node.matches('.sc-go, .stack-credit-go')) return { x: box.left + box.width / 2 - own.left, y: box.top + box.height / 2 - own.top, size: 1, box };
    const text = document.createRange();
    text.selectNodeContents(node);
    const line = text.getClientRects()[0];
    return line && { x: line.left - own.left, y: line.top - own.top, size: line.height, box };
  }
  function slideCard(event) {
    if (event.target.closest('[data-stack-turn]')) return;
    const card = event.target.closest('.sc-card > summary, .stack-credit-head')?.parentElement;
    if (!card || !mayMove(card)) return;
    const running = slides.get(card), rows = [...card.children].filter(node => node.matches('.stack-credit-exp, .sc-card > :not(summary)'));
    if (running?.waiting) return; // two presses within one frame: the first one's start is what is on screen
    const before = card.getBoundingClientRect(), from = before.height;
    const shown = running && rows[0] ? Number(getComputedStyle(rows[0]).opacity) : isOpen(card) ? 1 : 0;
    const heads = [...card.querySelectorAll(HEAD_PARTS)].map(node => [node, seen(before, node)]);
    const slide = { waiting: true, stop: () => {} };
    slides.set(card, slide);
    requestAnimationFrame(() => {
      slide.waiting = false;
      running?.stop();
      const own = card.getBoundingClientRect(), to = own.height, end = isOpen(card) ? 1 : 0;
      if (!card.isConnected || from === to) { slides.delete(card); return; }
      const timing = { duration: 150, easing: 'cubic-bezier(.21,.82,.27,1.045)' };
      // Every place is read before anything moves. The rows go with the lowest part of the head, the bar above them.
      let lowest = 0, shift = 0;
      const moves = [];
      for (const [node, was] of heads) {
        const now = seen(own, node);
        if (!was || !now) continue;
        const box = now.box;
        if (now.y > lowest && !node.matches('.sc-go, .stack-credit-go')) { lowest = now.y; shift = was.y - now.y; }
        moves.push([node, { transformOrigin: `${now.x + own.left - box.left}px ${now.y + own.top - box.top}px`,
          transform: `translate(${was.x - now.x}px, ${was.y - now.y}px) scale(${was.size / now.size})` }]);
      }
      for (const node of rows) moves.push([node, { transformOrigin: '0 0', transform: `translate(0, ${shift}px)` }]);
      const height = card.animate([{ height: from + 'px' }, { height: to + 'px' }], timing);
      const others = rows.map(node => node.animate([{ opacity: shown }, { opacity: end, offset: .6 }, { opacity: end }], timing.duration));
      for (const [node, start] of moves) {
        others.push(node.animate([start, { transformOrigin: start.transformOrigin, transform: 'none' }], timing));
      }
      card.classList.add('is-sliding');
      slide.stop = () => {
        height.onfinish = null;
        if (slides.get(card) === slide) slides.delete(card);
        card.classList.remove('is-sliding');
        for (const move of [height, ...others]) move.cancel();
      };
      height.onfinish = slide.stop;
    });
  }
  function centreNow() {
    const row = chipRow();
    const chip = row && row.querySelector('[aria-pressed="true"]');
    if (!row || !chip) return;
    const r = row.getBoundingClientRect(), c = chip.getBoundingClientRect();
    if (!r.width) return;
    row.scrollLeft += (c.left + c.width / 2) - (r.left + r.width / 2);
  }
  function settleCentre() {
    centreNow();
    const row = chipRow();
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => {
      // A row that is gliding to its place (periodMotion) is not set there a second time.
      if (row && row === gliding) gliding = null;
      else if (row === chipRow()) centreNow();
    });
  }
  function autoCentre() { if (!userScrolled) settleCentre(); }
  // The first chip whose box starts inside the row, and where it starts: the anchor a re-render keeps in place.
  function anchorOf(row) {
    if (!row) return null;
    const left = row.getBoundingClientRect().left;
    const chip = [...row.querySelectorAll('[data-stack-period]')].find(c => c.getBoundingClientRect().right > left);
    return chip ? { key: chip.getAttribute('data-stack-period'), at: chip.getBoundingClientRect().left - left } : null;
  }
  function placeRow(row, anchor) {
    if (!row) return;
    if (!row.dataset.stackWatched) {
      row.dataset.stackWatched = '1';
      for (const type of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
        row.addEventListener(type, () => { userScrolled = true; }, { passive: true });
      }
    }
    if (centre || !userScrolled) { centre = false; settleCentre(); return; }
    const chip = anchor && row.querySelector(`[data-stack-period="${CSS.escape(anchor.key)}"]`);
    if (chip) row.scrollLeft += (chip.getBoundingClientRect().left - row.getBoundingClientRect().left) - anchor.at;
  }

  // A throw in the shell's own drawing shows the retry state, never a blank page.
  function fallBack(error) { showRetry(error); }
  // Owner decision (Dale, 2026-11-17; #2095): a plain marker, no amount, when Forecast's payday check found a shortfall
  // ("Payday shortfall reported"). A check that could not run prints nothing (CORE1-r4 R2, L2). The page only reads two published
  // verdicts: paydayAllocation's obligations / essentials shortfall and the active period's fromTodayFunding.
  // It stands on the pay period that is short and on no other (#2563): the running one while today's money does not reach, else the one of the
  // payday Forecast names. When Forecast withholds that day, it stays on the running one.
  function paydayMarker(recommendation) {
    if (!recommendation) return null;
    const all = recommendation.payPeriodViews || [], active = all.find(view => view && view.role === 'active');
    const funding = (active && active.fromTodayFunding) || {}, alloc = recommendation.paydayAllocation || {};
    // CORE1-r4 R2 (L2; amendment 3.3): a check that could not run prints nothing (no explanatory marker).
    if (funding.status !== 'ready' && funding.status !== 'funding-gap') return null;
    const short = amount => amount != null && Number.isFinite(Number(amount)) && Number(amount) > 0;
    const today = short((alloc.obligations || {}).shortfall) || short((alloc.essentials || {}).shortfall);
    if (funding.status === 'ready' && !today) return null;
    const payday = !today && !short(funding.operatingShortfall) && funding.gap ? funding.gap.payday : null;
    const period = payday ? all.find(view => view && view.start <= payday && view.end >= payday) : active;
    return period && keyOf(period) === state.selectedPeriodKey ? { text: 'Payday shortfall reported', kind: 'reported' } : null;
  }
  // A period press changes the selection in the current reading. Only a real redraw (new reading, clock label,
  // or another renderer) replaces the timeline; its chip figures never depend on which chip is pressed.
  let drawnTimeline = null;
  function renderAll(selectionOnly = false, motion = null) {
    if (failed) return;
    try { drawAll(selectionOnly, motion); } catch (error) { fallBack(error); }
  }
  function drawAll(selectionOnly, motion) {
    const el = mount();
    for (const card of el.querySelectorAll('.is-sliding')) slides.get(card)?.stop();
    const pile = el.querySelector('[data-stack-pile]');
    let keepPlace = () => {};
    try { keepPlace = holdPlace(pile); } catch (error) { /* Only the place is lost: the page is drawn all the same. */ }
    const saved = savedShown();
    drawTime(el);
    const overlay = state.data?.liveOverlay;
    const affected = overlay?.scopedCardRefresh === true
      ? state.recommendation?.payPeriodViews?.find(view => view.role === 'active')?.stackSummary?.credit?.lines
        .filter(line => line.cardActivityHold === true && !line.independentPurchaseProgress && !line.independentSpend)
        .map(line => StackBlocks.cardName(state.data, line.id, line.label)) : null;
    el.querySelector('[data-stack-refresh-status]').textContent = state.undatedRefresh
      ? 'Refresh withheld. The last refresh time is unavailable.'
      : affected?.length ? (overlay.retainedRefresh ? 'Showing the earlier reading.' : 'Refresh updated.') : '';
    const marker = saved ? null : paydayMarker(state.recommendation);
    const hideCash = state.undatedRefresh || !!state.settlementFacts || !!saved || (state.heldPaydayKey != null && state.heldPaydayKey === state.selectedPeriodKey);
    const timeline = el.querySelector('[data-stack-block="timeline"]');
    const oldRow = timeline.querySelector('[data-stack-chips]');
    const anchor = !centre && userScrolled ? anchorOf(oldRow) : null;
    const list = views(), now = todayKey(list);
    const hideRisk = hideCash || !!overlay?.retainedRefresh || state.heldPaydayKey != null;
    let centredEarly = false;
    if (selectionOnly && oldRow && drawnTimeline?.row === oldRow
      && drawnTimeline.recommendation === state.recommendation && drawnTimeline.now === now && drawnTimeline.hideRisk === hideRisk) {
      oldRow.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      oldRow.querySelector('[data-stack-period="' + CSS.escape(state.selectedPeriodKey) + '"]')?.setAttribute('aria-pressed', 'true');
      centredEarly = motion?.centreEarly(oldRow) === true;
      if (centredEarly) showNow(el, now);
    } else {
      timeline.innerHTML = timelineHtml(hideRisk, list, now);
      drawnTimeline = { row: timeline.querySelector('[data-stack-chips]'), recommendation: state.recommendation, now, hideRisk };
    }
    el.querySelector('[data-stack-period-head]').innerHTML = periodHeadHtml(list, now);
    const ctx = { ...context(), paydayMarker: marker };
    let markerPlaced = false;
    for (const name of ORDER) {
      const container = el.querySelector(`[data-stack-block="${name}"]`);
      const renderFn = renderers.get(name);
      if (!container || !renderFn) continue;
      if (saved) {
        if (name === 'waterfall') renderFn(container, { ...ctx, savedBudgetClose: saved });
        else container.innerHTML = '';
        if (name === 'sheet') window.StackSheet?.close?.();
        continue;
      }
      try {
        const rendered = renderFn(container, name === 'waterfall' && state.settlementFacts
          ? { settlementFacts: state.settlementFacts } : ctx);
        if (name === 'cards') markerPlaced = rendered === true;
      } catch (error) {
        container.innerHTML = '';
        window.StackSheet?.close?.();
        if (typeof console !== 'undefined') console.error('stack block ' + name + ' failed', error);
      }
    }
    const markerEl = el.querySelector('[data-stack-payday-marker]');
    const fallback = markerPlaced ? null : marker;
    markerEl.textContent = fallback ? fallback.text : '';
    markerEl.removeAttribute('data-shortfall-reported');
    markerEl.removeAttribute('data-shortfall-unavailable');
    if (fallback) markerEl.setAttribute(fallback.kind === 'reported' ? 'data-shortfall-reported' : 'data-shortfall-unavailable', '');
    // Display order only: a failure here leaves the blocks where they were drawn (the default order).
    try { arrangePile(el); keepPlace(); } catch (error) {
      if (typeof console !== 'undefined') console.warn('stack order failed; default order kept', error);
    }
    // Finish the whole drawing before measuring/centring the chip row. Do not force a separate layout between
    // replacing the timeline and drawing the figures underneath it. The selected answer has already been drawn.
    if (!centredEarly) {
      placeRow(timeline.querySelector('[data-stack-chips]'), anchor);
      showNow(el, now);
    }
  }

  // Reorderable stacks (Dale, 2026-11-24, lead dispatch): below the fixed timeline and income (waterfall) stacks, every
  // card (each Bills, Budget, Savings... card, and Credit) can be pressed and held, dragged up or down and dropped. The
  // order is a per-device convenience in browser storage: every read and write is guarded, and with storage empty,
  // blocked or unreadable the default order (as drawn) stands. A card not in the saved order keeps its default place.
  // No figure, total or Forecast output is read or changed here; the cards are moved as drawn, whole.
  //
  // Each movable card sits in its own slot section of the pile, in the order shown, so reading and Tab order match what
  // is on screen. A keyboard moves the focused card with Alt+Up / Alt+Down; a screen reader has a hidden "Move up" and
  // "Move down" pair per card (out of the Tab order, no visible buttons); each move is announced.
  const ORDER_KEY = 'atlas.stackOrder.v1';
  const HOLD_MS = 450, SLOP = 10;
  // Auto-scroll while dragging (Dale's stacks, #1629 note): within EDGE px of the top or bottom of the screen, a held
  // card scrolls the page, faster the closer it is to the edge (up to MAX_STEP px a frame), so it can be dropped
  // anywhere in the pile. Pixels, not figures.
  const EDGE = 72, MAX_STEP = 18;
  function savedOrder() {
    try {
      const raw = window.localStorage && window.localStorage.getItem(ORDER_KEY);
      const list = raw ? JSON.parse(raw) : null;
      return Array.isArray(list) ? list.filter(id => typeof id === 'string') : [];
    } catch (error) { return []; }
  }
  function saveOrder(ids) {
    try { if (window.localStorage) window.localStorage.setItem(ORDER_KEY, JSON.stringify(ids)); } catch (error) { /* per-device only */ }
  }
  // The saved order over the cards drawn now: saved cards in their saved order; a card the saved order does not name
  // goes right after the card before it in the default order (or first).
  function orderOf(defaults, saved) {
    const out = saved.filter((id, i) => defaults.includes(id) && saved.indexOf(id) === i);
    defaults.forEach((id, i) => {
      if (out.includes(id)) return;
      let at = 0;
      for (let j = i - 1; j >= 0; j--) { const k = out.indexOf(defaults[j]); if (k >= 0) { at = k + 1; break; } }
      out.splice(at, 0, id);
    });
    return out;
  }
  const slotsOf = pile => [...pile.children].filter(node => node.hasAttribute && node.hasAttribute('data-stack-slot'));
  const slotName = slot => {
    const head = slot.querySelector('.sc-t, .stack-credit-title');
    return head ? head.textContent.trim() : slot.getAttribute('data-stack-slot');
  };
  const samePeriod = pile => !!state.selectedPeriodKey && pile.__drawnPeriod === state.selectedPeriodKey;
  const listName = list => list.getAttribute('data-stack-card') || list.className;
  // The line under the finger stays under it when a refresh redraws the cards, also when a line above it comes or goes. Where no
  // finger has been, it is the line at the top of the screen. If the line itself is gone, the next one that is left. Places
  // on the screen, not figures.
  const LINES = 'summary, .sc-list li, .stack-credit-head, .stack-credit-line';
  let fingerAt = 0;
  for (const type of ['touchstart', 'touchmove', 'pointerdown']) {
    window.addEventListener?.(type, event => { fingerAt = (event.touches?.[0] || event).clientY; }, { passive: true, capture: true });
  }
  function linesOf(pile) {
    const lines = new Map();
    for (const line of pile.querySelectorAll(LINES)) {
      const slot = line.closest('[data-stack-slot]')?.getAttribute('data-stack-slot');
      const name = slot + ' ' + (line.matches('summary, .stack-credit-head') ? line.parentElement.className.split(' ')[0]
        : line.getAttribute('data-stack-sheet') || line.textContent);
      let key = name;
      for (let again = 2; lines.has(key); again++) key = name + ' ' + again;
      lines.set(key, line);
    }
    return lines;
  }
  function holdPlace(pile) {
    // Behind an open sheet the page stands still, and the sheet itself puts it back (stack-sheet.js).
    if (!pile || !samePeriod(pile) || root.classList.contains('stack-sheet-open')) return () => {};
    const lines = [...linesOf(pile)].map(([key, line]) => ({ key, box: line.getBoundingClientRect() })).filter(line => line.box.height);
    const under = y => lines.findLastIndex(line => line.box.top <= y && line.box.bottom > y);
    const at = under(fingerAt) >= 0 ? under(fingerAt) : under(0);
    return () => {
      if (at < 0) return;
      const now = linesOf(pile), kept = [...lines.slice(at), ...lines.slice(0, at).reverse()].find(line => now.has(line.key));
      const moved = kept ? now.get(kept.key).getBoundingClientRect().top - kept.box.top : 0;
      if (moved) window.scrollBy({ top: moved, left: 0, behavior: 'instant' });
    };
  }
  function arrangePile(el) {
    const pile = el.querySelector('[data-stack-pile]');
    const cards = el.querySelector('[data-stack-block="cards"]');
    const credit = el.querySelector('[data-stack-block="credit"]');
    if (!pile || !cards || !credit) return;
    // A refresh redraws the cards. A list that is open stays open, only for the same selected period and never with its
    // previous figures.
    const open = samePeriod(pile) ? new Set([...pile.querySelectorAll('[data-stack-slot-card] details[open]')].map(listName)) : new Set();
    pile.__drawnPeriod = state.selectedPeriodKey;
    for (const old of pile.querySelectorAll('[data-stack-slot-card]')) old.remove();
    const slots = [];
    for (const card of [...cards.querySelectorAll('[data-stack-card]')]) {
      const slot = document.createElement('section');
      slot.className = 'stack-block stack-bare sc-cards stack-slot';
      slot.setAttribute('data-stack-slot', card.getAttribute('data-stack-card'));
      slot.setAttribute('data-stack-slot-card', '');
      for (const list of [card, ...card.querySelectorAll('details')]) {
        if (!open.has(listName(list))) continue;
        list.open = true;
        if (list === card) card.querySelector('summary')?.setAttribute('aria-expanded', 'true');
      }
      slot.appendChild(card);
      slots.push(slot);
    }
    // Once its cards are in their slots the cards' frame is emptied (the pile hides an empty block); Credit is its own slot.
    if (slots.length) cards.innerHTML = '';
    for (const old of credit.querySelectorAll(':scope > [data-stack-move]')) old.remove();
    const creditShown = !!credit.firstElementChild;
    if (creditShown) credit.setAttribute('data-stack-slot', 'credit');
    else credit.removeAttribute('data-stack-slot');
    credit.classList.toggle('stack-slot', creditShown);
    if (creditShown) {
      const budget = slots.findIndex(slot => slot.getAttribute('data-stack-slot') === 'budget');
      slots.splice(budget < 0 ? slots.length : budget + 1, 0, credit);
    }
    const byId = new Map(slots.map(slot => [slot.getAttribute('data-stack-slot'), slot]));
    const ids = orderOf([...byId.keys()], savedOrder());
    for (const id of ids) pile.appendChild(byId.get(id));
    if (!creditShown) pile.appendChild(credit);
    for (const slot of slotsOf(pile)) addMoveControls(slot);
    wireReorder(el, pile);
  }
  function addMoveControls(slot) {
    if (slot.querySelector(':scope > [data-stack-move]')) return;
    const name = slotName(slot);
    for (const [dir, word] of [['up', 'up'], ['down', 'down']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'stack-move-sr';
      button.tabIndex = -1;
      button.setAttribute('data-stack-move', dir);
      button.textContent = 'Move ' + name + ' ' + word;
      slot.appendChild(button);
    }
  }
  function announce(el, text) {
    let live = el.querySelector('[data-stack-order-live]');
    if (!live) {
      live = document.createElement('p');
      live.className = 'stack-move-sr';
      live.setAttribute('aria-live', 'polite');
      live.setAttribute('data-stack-order-live', '');
      el.appendChild(live);
    }
    live.textContent = text;
  }
  function moveSlot(el, pile, slot, delta) {
    const list = slotsOf(pile);
    const from = list.indexOf(slot), to = from + delta;
    if (from < 0 || to < 0 || to >= list.length) return false;
    placeSlot(pile, slot, to);
    const ids = slotsOf(pile).map(node => node.getAttribute('data-stack-slot'));
    saveOrder(ids);
    announce(el, slotName(slot) + ' moved ' + (delta < 0 ? 'up' : 'down') + ', ' + (to + 1) + ' of ' + list.length + '.');
    return true;
  }
  function placeSlot(pile, slot, index) {
    const others = slotsOf(pile).filter(node => node !== slot);
    const before = others[index] || null;
    if (before) pile.insertBefore(slot, before);
    else if (others.length) others[others.length - 1].after(slot);
  }
  let reorderWired = null;
  function wireReorder(el, pile) {
    if (reorderWired === pile) return;
    reorderWired = pile;
    // Keyboard: Alt+Up / Alt+Down on a focused card moves it, and focus stays on it.
    pile.addEventListener('keydown', event => {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      const slot = event.target && event.target.closest && event.target.closest('[data-stack-slot]');
      if (!slot || slot.parentNode !== pile) return;
      event.preventDefault();
      const focused = document.activeElement;
      if (moveSlot(el, pile, slot, event.key === 'ArrowUp' ? -1 : 1) && focused && focused.focus) focused.focus({ preventScroll: false });
    });
    // Screen reader: the hidden Move up / Move down buttons.
    pile.addEventListener('click', event => {
      const button = event.target && event.target.closest && event.target.closest('[data-stack-move]');
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      const slot = button.closest('[data-stack-slot]');
      if (slot && moveSlot(el, pile, slot, button.getAttribute('data-stack-move') === 'up' ? -1 : 1)) button.focus();
    }, true);
    // Press and hold, then drag. A tap (released before the hold) and a scroll (moved before the hold) are left alone.
    let press = null, lifted = null, swallowClick = false, frame = null;
    const scrollTop = () => window.pageYOffset || document.documentElement.scrollTop || 0;
    // The held card follows the finger in page terms, so it stays under the finger while the page scrolls beneath it.
    const follow = () => {
      if (lifted) lifted.slot.style.transform = 'translateY(' + (lifted.y - lifted.startY + scrollTop() - lifted.startScroll) + 'px)';
    };
    const edgeStep = y => {
      const bottom = window.innerHeight || document.documentElement.clientHeight || 0;
      if (y < EDGE) return -MAX_STEP * Math.min(1, (EDGE - y) / EDGE);
      if (y > bottom - EDGE) return MAX_STEP * Math.min(1, (y - (bottom - EDGE)) / EDGE);
      return 0;
    };
    const autoScroll = () => {
      frame = null;
      if (!lifted) return;
      const step = edgeStep(lifted.y);
      if (!step) return;
      // Within the page as it was when the card was lifted: the moving card itself must not stretch the page.
      const before = scrollTop();
      window.scrollTo(0, Math.max(0, Math.min(lifted.maxScroll, before + step)));
      follow();
      if (scrollTop() !== before) frame = window.requestAnimationFrame(autoScroll);
    };
    const clear = () => {
      if (press && press.timer) clearTimeout(press.timer);
      press = null;
    };
    const drop = commit => {
      const slot = lifted && lifted.slot;
      if (!slot) return;
      const y = lifted.y;
      if (frame != null) { window.cancelAnimationFrame(frame); frame = null; }
      slot.classList.remove('is-lifted');
      slot.style.transform = '';
      root.classList.remove('stack-dragging');
      lifted = null;
      if (!commit) return;
      const others = slotsOf(pile).filter(node => node !== slot);
      let index = others.length;
      for (let i = 0; i < others.length; i++) {
        const r = others[i].getBoundingClientRect();
        if (y < r.top + r.height / 2) { index = i; break; }
      }
      const before = slotsOf(pile).indexOf(slot);
      placeSlot(pile, slot, index);
      const after = slotsOf(pile).indexOf(slot);
      if (after !== before) {
        saveOrder(slotsOf(pile).map(node => node.getAttribute('data-stack-slot')));
        announce(el, slotName(slot) + ' moved to ' + (after + 1) + ' of ' + slotsOf(pile).length + '.');
      }
    };
    pile.addEventListener('pointerdown', event => {
      if (event.button !== 0 || lifted) return;
      const slot = event.target && event.target.closest && event.target.closest('[data-stack-slot]');
      if (!slot || slot.parentNode !== pile) return;
      clear();
      press = { slot, x: event.clientX, y: event.clientY, id: event.pointerId };
      press.timer = setTimeout(() => {
        if (!press) return;
        const page = document.documentElement;
        lifted = { slot: press.slot, startY: press.y, y: press.y, id: press.id, startScroll: scrollTop(),
          maxScroll: Math.max(0, page.scrollHeight - (window.innerHeight || page.clientHeight || 0)) };
        press = null;
        swallowClick = true;
        slot.classList.add('is-lifted');
        root.classList.add('stack-dragging');
        if (navigator.vibrate) { try { navigator.vibrate(10); } catch (error) { /* optional */ } }
      }, HOLD_MS);
    });
    pile.addEventListener('pointermove', event => {
      // A finger (or mouse) that travels before the hold is a scroll or a swipe, not a lift: pixels, not a figure.
      const dx = event.clientX - press?.x, dy = event.clientY - press?.y;
      if (press && event.pointerId === press.id && (dx > SLOP || dx < -SLOP || dy > SLOP || dy < -SLOP)) clear();
      if (lifted && event.pointerId === lifted.id) {
        lifted.y = event.clientY;
        follow();
        if (frame == null && edgeStep(lifted.y)) frame = window.requestAnimationFrame(autoScroll);
      }
    });
    const end = event => {
      if (press && event.pointerId === press.id) clear();
      if (lifted && event.pointerId === lifted.id) drop(event.type === 'pointerup');
    };
    pile.addEventListener('pointerup', end);
    pile.addEventListener('pointercancel', end);
    // While a card is lifted, a touch moves it, never the page.
    pile.addEventListener('touchmove', event => { if (lifted) event.preventDefault(); }, { passive: false });
    // The long press is not a tap: the click that follows a hold does not open or close anything.
    pile.addEventListener('click', event => {
      if (!swallowClick) return;
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    pile.addEventListener('pointerdown', () => { if (!lifted) swallowClick = false; }, true);
    pile.addEventListener('contextmenu', event => { if (press || lifted) event.preventDefault(); });
  }

  // The answer the server sent with the data, only when it is this build's answer to the very question the page would ask now;
  // otherwise null, and the page asks Forecast itself. The list is copied, as the page may replace a finished period in it.
  function serverAnswer(d, periods, settlementEvidence) {
    const sent = d.forecastAnswers;
    if (!sent || !/\d/.test(sent.build) || sent.build !== document.querySelector('.running-build')?.textContent) return null;
    const { key } = StackBlocks.question(Forecast, d, periods, settlementEvidence);
    const advice = sent.answers.find(answer => answer.key === key)?.advice;
    return advice ? { ...advice, payPeriodViews: [...advice.payPeriodViews] } : null;
  }

  // A provider match says nothing about settlement, saved periods or the
  // other inputs attached afterwards. Compare the entire delivered JSON
  // and periods in this tab, allowing only the clocks of this fetch to move.
  let lastForecast = null;
  function sameDayInputs(d, periods) {
    const live = d?.liveOverlay, at = instant(live?.fetchedAt), packet = live?.currentPeriodActuals;
    if (!at || live.observedAt !== at || Forecast.financialDate(at) !== d.meta?.asOf
        || live.applied !== true || live.operatingPlan !== 'live' || live.retainedRefresh
        || live.paydayViewAsOf || packet?.transactionCoverage !== 'complete'
        || packet.pendingCoverage !== 'complete') return null;
    if (live.scopedCardRefresh && (live.scopedCardRefresh !== true
        || !d.refreshTrust?.coverageLimits?.some(row => row?.id === 'card-purchase-coverage-unconfirmed'))) return null;
    // A tie with an archived transfer leaves the archive in charge. A
    // later reading can reverse that decision without any ledger edit.
    const earlier = stamp => instant(stamp) && Date.parse(stamp) < Date.parse(at);
    for (const row of d.periodHistory || []) {
      const saved = row.content?.publication;
      if (!earlier(row.capturedAt) || !saved
          || [saved.paydayTransferReadAt, saved.budgetCloseReadAt].some(t => t != null && !earlier(t))) return null;
    }
    const closed = live.closedPeriods;
    const reads = closed?.reads?.map(row => ({ ...row, list: row.list.map(entry =>
      ({ ...entry, at: entry.at === at ? ['current'] : ['fixed', entry.at] })) }));
    const overlay = { ...live, fetchedAt: null, observedAt: null,
      ...(reads ? { closedPeriods: { ...closed, reads } } : {}) };
    // The server's finished answers (scripts/page-answer.js) are no input: they come with one of two equal readings, or with none.
    return JSON.stringify([{ ...d, liveOverlay: overlay, forecastAnswers: undefined }, periods]);
  }
  // The server attests the same admitted reading via unchangedFrom. Keep
  // the phone's own answer only if its Forecast also withheld Bills backing
  // and reported no other card issue with the page's settlement and history.
  function scopedBillsHold(answer) {
    const coverage = answer?.cardPurchaseCoverage;
    if (answer?.scopedCardRefresh !== true || coverage?.status !== 'unavailable'
        || !Array.isArray(coverage.issues) || !coverage.issues.length) return false;
    for (const issue of coverage.issues) if (issue?.code !== 'coverage-bills-backing-unconfirmed') return false;
    return true;
  }
  function liveRecommendation(d, periods, unchangedFrom, read) {
    const previous = lastForecast;
    lastForecast = null;
    let inputs;
    try { inputs = sameDayInputs(d, periods); } catch (_) { /* Uncertain inputs always compute. */ }
    const at = d.liveOverlay?.fetchedAt;
    if (inputs && previous && previous.at === unchangedFrom && previous.inputs === inputs
        && Date.parse(at) >= Date.parse(previous.at)) {
      try {
        const answer = structuredClone(previous.answer);
        // Both Forecast options carry the whole-reading timestamps by reference.
        for (const options of [answer.simOptions, answer.planOptions]) {
          if (options?.closedPeriods) options.closedPeriods = d.liveOverlay.closedPeriods;
        }
        lastForecast = { ...previous, at };
        return answer;
      } catch (_) { /* Fall through to the normal calculation. */ }
    }
    const answer = read(d);
    if (inputs && answer && (!d.liveOverlay.scopedCardRefresh || scopedBillsHold(answer))) {
      try { lastForecast = { inputs, at, answer: structuredClone(answer) }; } catch (_) { /* No reuse. */ }
    }
    return answer;
  }

  // What a reload must not lose, kept for this tab only and gone when it closes: the chosen pay period (its first day, for the
  // day it was chosen on) and a message to Money that is not sent yet. No figure, and nothing of a message once it is sent.
  const VISIT_KEY = 'atlas.stackVisit.v1';
  const today = () => (typeof householdDayNow === 'function' ? householdDayNow() : null);
  function visited() {
    try {
      const kept = JSON.parse(window.sessionStorage.getItem(VISIT_KEY)) || {}, out = {};
      if (/^\d{4}-\d\d-\d\d$/.test(kept.period) && kept.day && kept.day === today()) { out.period = kept.period; out.day = kept.day; }
      if (typeof kept.draft === 'string' && kept.draft) out.draft = kept.draft.slice(0, 2000);
      return out;
    } catch (error) { return {}; }
  }
  function visit(change) {
    const { period, draft } = { ...visited(), ...change };
    try {
      if (!period && !draft) window.sessionStorage.removeItem(VISIT_KEY);
      else window.sessionStorage.setItem(VISIT_KEY, JSON.stringify({ period, day: period && today(), draft }));
    } catch (error) { /* this page only */ }
  }
  let returnTo = visited().period || null;

  // Back closes what lies over the page, the uppermost first, and leaves the page only when nothing does. Each layer is one
  // step in the browser's history, pushed as it opens and taken back when it is closed by hand. The chat (money-bot.js) is
  // read by its marks on the page and closed the way Escape closes it: its settings, its bar, then the sheet.
  function backCloses() {
    if (typeof MutationObserver !== 'function' || !window.history?.pushState || typeof KeyboardEvent !== 'function') return;
    const page = document.documentElement, steps = window.history;
    const settings = () => document.getElementById('money-set');
    const layers = () => page.classList.contains('stack-sheet-open') + page.classList.contains('money-picking') + (settings()?.hidden === false);
    const depth = () => steps.state?.atlasLayers || 0;
    let leaving = false, settingsSeen = false;
    function follow() {
      if (!settingsSeen && settings()) { settingsSeen = true; new MutationObserver(follow).observe(settings(), { attributes: true, attributeFilter: ['hidden'] }); }
      if (leaving) return;
      const open = layers();
      if (open > depth()) {
        // The page keeps its place itself: the browser must not put it back where it was when the layer opened.
        steps.scrollRestoration = 'manual';
        while (depth() < open) steps.pushState({ ...steps.state, atlasLayers: depth() + 1 }, '');
      } else if (open < depth()) { leaving = true; steps.go(open - depth()); }
      else if (!open) steps.scrollRestoration = 'auto';
    }
    window.addEventListener('popstate', () => {
      if (leaving) leaving = false;
      else for (let left = 3; left && layers() > depth(); left--) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      follow();
    });
    new MutationObserver(follow).observe(page, { attributes: true, attributeFilter: ['class'] });
    follow();
  }

  // The unsent message is put back once the chat has set its field on the page.
  function keepDraft() {
    if (typeof MutationObserver !== 'function') return;
    const isField = event => event.target?.id === 'money-msg';
    document.addEventListener('input', event => { if (isField(event)) visit({ draft: event.target.value.trim() ? event.target.value : undefined }); });
    document.addEventListener('submit', event => { if (event.target?.id === 'money-bar') visit({ draft: undefined }); }, true);
    const { draft } = visited();
    if (!draft) return;
    const wait = new MutationObserver(() => {
      const field = document.getElementById('money-msg');
      if (!field) return;
      wait.disconnect();
      if (field.value) return;
      field.value = draft;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    wait.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  }

  function render(d, periods, history, unchangedFrom) {
    if (failed) return;
    const before = state.ready ? { ...state } : null;
    try { prepare(d, periods, unchangedFrom); } catch (error) { fallBack(error); return; }
    // An open list belongs to the period it was opened in. If the page moves on to another one, it does so when the list is closed.
    arrived = null;
    if (before && listOpen() && before.selectedPeriodKey !== state.selectedPeriodKey) {
      arrived = { now: { ...state }, d };
      Object.assign(state, before);
      return;
    }
    drawNew(d);
  }
  let arrived = null;
  const listOpen = () => !!root?.classList?.contains('stack-sheet-open');
  function drawNew(d) {
    if (typeof periodDrawn === 'function') periodDrawn(views().find(v => keyOf(v) === currentKey())?.end, d);
    renderAll();
  }
  if (root && typeof MutationObserver === 'function') new MutationObserver(() => {
    if (!arrived || listOpen()) return;
    const { now, d } = arrived;
    arrived = null;
    Object.assign(state, now);
    drawNew(d);
  }).observe(root, { attributes: true, attributeFilter: ['class'] });
  function prepare(d, periods, unchangedFrom) {
    const wasFollowingNow = !!state.selectedPeriodKey && state.selectedPeriodKey === currentKey();
    // Never publish a retained picture that cannot be dated (#1439).
    // Withhold the picture, not the shell: Refresh can replace it in this tab.
    if (d?.liveOverlay?.retainedRefresh && !updatedInstant(d)) {
      lastForecast = null;
      if (!state.undatedRefresh) state.undatedFollowedNow = wasFollowingNow;
      state.undatedRefresh = true;
      state.data = state.periods = state.recommendation = state.savedBudgetClose = state.heldPaydayKey = state.settlementFacts = null;
      state.ready = true;
      return;
    }
    // The page's own default while the plan was unavailable (today's period, or the saved close shown in its place) is not
    // a choice: when live data replaces that shell the page lands on today unless the household pressed a period chip.
    const wasShell = state.data?.liveOverlay?.operatingPlan === 'unavailable';
    const nowLive = d?.liveOverlay?.applied === true && d.liveOverlay.operatingPlan !== 'unavailable';
    // A live-applied picture (a saved or recent one, with or without a retained marker, dated by an earlier pay period)
    // replaced by another live view is the same hand-off: a page that was following today lands on today's period.
    const wasLive = state.data?.liveOverlay?.applied === true && !wasShell;
    const leavingRetained = wasLive && nowLive;
    const recoveringNow = (state.undatedFollowedNow || (wasFollowingNow && !state.savedBudgetClose
      && state.data?.liveOverlay?.applied === false && state.data.liveOverlay.operatingPlan === 'unavailable')
      || (wasShell && nowLive && !state.chose)
      || (wasFollowingNow && leavingRetained && !state.chose))
      && d?.liveOverlay?.applied === true;
    state.undatedRefresh = state.undatedFollowedNow = false;
    d = onPayday(d);
    if (d !== state.data) state.arrivedOn = today();
    state.data = d;
    state.periods = periods;
    // The same settlement gate the current page applies first (plan.js planSettlementOutcome, ATLAS-080):
    // an unavailable outcome never publishes a recommendation. A separate, allowlisted disclosure may be available.
    const settlement = typeof planSettlementOutcome === 'function' ? planSettlementOutcome(d) : { kind: 'none' };
    // Timing only (public/client-timing.js): brackets this call as Forecast compute during the first render.
    const computeTimer = typeof AtlasClientTiming !== 'undefined' ? AtlasClientTiming.computeStart() : null;
    const settlementEvidence = settlement.kind === 'qualified' ? settlement.evidence : null;
    const read = d => serverAnswer(d, periods, settlementEvidence)
      || Forecast.recommend(d.plan, d.meta && d.meta.asOf, Forecast.budgetRecommendInputs(d, { periods, settlementEvidence }));
    if (settlement.kind === 'unavailable' || !d?.plan || typeof Forecast === 'undefined') {
      lastForecast = state.recommendation = null;
    } else state.recommendation = liveRecommendation(d, periods, unchangedFrom, read);
    // A finished period keeps the figure and every line it had while it ran, its Budget still set aside, until the bank's list is from after its
    // last day (#2560; asItRan), however many paydays pass meanwhile. Only a saved Surplus or a posted payday transfer is final before that. After
    // it the period is worked out from the reading. Where that gives the one that ended last no figure, or a row saved while it ran, it keeps the
    // running one all the same.
    const periodViews = state.recommendation?.payPeriodViews || [], payday = d?.liveOverlay?.paydayViewAsOf;
    const running = payday || periodViews.find(v => v.role === 'active')?.start;
    for (const [i, finished] of periodViews.entries()) {
      if (!running || !(finished?.end < running)) continue;
      // Without the saved periods its figure while it ran is no better than the one today's plan gives: a dash (#2797, withholdUnavailableHistory).
      if (historyUnavailable(finished) && (StackBlocks.periodsMissing(d) || finished.savedHistoryUnavailable.reason === 'history-held')) continue;
      const late = StackBlocks.asItRan(Forecast, d, finished.start), last = Forecast.addDays(finished.end, 1) === running;
      const blank = last && (late || payday) && (surplusOf(finished) === null || finished.stackSummary.surplus.basis === 'last-recorded-snapshot');
      const open = late && !finished.capturedClose && !provedSurplus(finished);
      const ran = blank || open ? read(late || { ...d, liveOverlay: { ...d.liveOverlay, paydayViewAsOf: undefined } })
        .payPeriodViews.find(v => v.start === finished.start && surplusOf(v) !== null) : null;
      // With the Budget let go a period never has less than with it set aside: one dated back that says so is not shown.
      if (ran && (blank || late.meta.asOf === d.meta.asOf || surplusOf(ran) <= surplusOf(finished))) periodViews[i] = endedPeriod(ran, finished);
      if (blank || open) periodViews[i] = untilRead(periodViews[i], (late || d).meta.asOf);
    }
    state.settlementFacts = settlement.kind === 'unavailable' && typeof Forecast !== 'undefined'
      && typeof Forecast.budgetSettlementIndependentFacts === 'function'
      ? Forecast.budgetSettlementIndependentFacts(d, settlement, periods) : null;
    if (computeTimer) AtlasClientTiming.computeEnd(computeTimer);
    state.recommendation = withholdRunning(d, withholdPlanOnly(d, withholdUnavailableHistory(state.recommendation), periods));
    state.savedBudgetClose = settlement.kind === 'unavailable' ? null
      : Forecast.savedBudgetCloseDisplay(d, state.recommendation);
    const list = views();
    const calendar = heldPayday(d, list);
    const rolled = calendar ? calendarPeriodRecommendation(d, state.recommendation, calendar, periods) : null;
    const held = rolled ? calendar : null;
    state.heldPaydayKey = held ? held.cycle.start : null;
    if (rolled) state.recommendation = rolled;
    // #2518. Ask for a transient page projection from the bank's last
    // observed packet when it still has a finished period's open payment. The history writers, the
    // kept readings and the server answer never request this extra calculation.
    const actuals = d?.liveOverlay?.currentPeriodActuals;
    if (d?.liveOverlay?.applied && state.recommendation?.payPeriodViews?.some(view => !view.capturedClose && view.end < d.meta?.asOf
          && actuals?.transactions?.some(tx => tx?.pending === true && tx.date >= view.start && tx.date <= view.end
            && tx.accountRole === 'household-cash'))) {
      const display = Forecast.recommend(d.plan, d.meta.asOf,
        { ...Forecast.budgetRecommendInputs(d, { periods, settlementEvidence }), finishedPendingPage: true });
      state.recommendation = { ...state.recommendation, payPeriodViews: state.recommendation.payPeriodViews.map(view => {
        if (view.capturedClose) return view;
        const candidate = display.payPeriodViews.find(other => other.start === view.start && other.end === view.end);
        const pending = candidate?.stackSummary?.finishedPendingSurplus;
        if (!pending || surplusOf(candidate, true) !== surplusOf(view, true)) return view;
        return { ...view, stackSummary: { ...view.stackSummary, finishedPendingSurplus: pending } };
      }) };
    }
    // Leaving an unavailable placeholder is not a user choice to inspect
    // that old period. Keep an explicit selection and any saved close.
    if (recoveringNow && !state.savedBudgetClose && currentKey()) {
      state.selectedPeriodKey = currentKey();
      state.chose = false;
    } else if ((held && wasFollowingNow) || !views().some(v => keyOf(v) === state.selectedPeriodKey)
      || (d.liveOverlay?.calendarAsOf && wasFollowingNow && !state.chose && state.selectedPeriodKey !== currentKey())) {
      const coldCurrent = d.liveOverlay?.calendarAsOf && !state.chose && currentKey();
      state.selectedPeriodKey = state.heldPaydayKey || coldCurrent || state.savedBudgetClose?.start || currentKey(list) || list[0]?.start || null;
    }
    // After a reload on the same day the page comes back to the period the household had chosen.
    if (returnTo && views().some(v => keyOf(v) === returnTo)) {
      state.selectedPeriodKey = returnTo;
      state.chose = returnTo !== currentKey(); // back on the current period the page follows today again
      returnTo = null;
    }
    state.ready = true;
  }

  function applyChrome() {
    if (!root) return;
    root.classList.add('stack-view');
    // The shell's stylesheet (tokens, pile, header, timeline), then one stylesheet per block, each owned by its block.
    for (const href of ['/budget-stack-fonts.css', '/stack.css', ...ORDER.map(name => `/stack-${name}.css`)]) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      if (href === '/stack.css' || href === '/budget-stack-fonts.css') link.addEventListener('load', autoCentre);
      // A Stack stylesheet that fails to load would leave the page unstyled: show the retry state (reviewer, #1439).
      // The font stylesheet is exempt: without it the page still reads, in the fallback fonts.
      if (href !== '/budget-stack-fonts.css') {
        link.addEventListener('error', () => fallBack(new Error('stack stylesheet failed to load: ' + href)));
      }
      document.head.appendChild(link);
    }
  }
  try { applyChrome(); } catch (error) { fallBack(error); return; }
  // Neither may cost the page: without them it is the page as it was.
  for (const extra of [backCloses, keepDraft]) try { extra(); } catch (error) { console.error('stack: ' + extra.name, error); }
  // Web fonts widen the chips when they arrive (and a cold iOS Safari load lays out late): re-centre then too, while the
  // row is still the page's to place.
  if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') document.fonts.ready.then(autoCentre);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('load', autoCentre);

  // A block script that fails to load would leave the Stack page without its waterfall, cards, Credit or sheets:
  // once the document has parsed (every block script has run or failed), any block that never registered shows the
  // retry state (reviewer, #1439). Checked only when the shell runs during parsing, as it does from
  // index.html; a harness that loads it otherwise draws what registered.
  if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', () => {
      const missing = ORDER.filter(name => !renderers.has(name));
      if (missing.length) fallBack(new Error('stack block script failed to load: ' + missing.join(', ')));
    }, { once: true });
  }

  if (typeof App !== 'undefined' && App.register) {
    App.register(render);
    // App.boot starts in plan.js, before this file loads, and App.register does not replay a render that already
    // happened: when the data has already arrived, draw now from what App holds.
    if (App.data) render(App.data, App.periods, App.history);
  }
})();
} catch (error) {
  showRetry(error);
}
})();
