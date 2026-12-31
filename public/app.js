'use strict';
/* Shared core for every page — helpers, charts, theme, navigation, data boot.
   Page-specific rendering lives in plan.js, modellers.js, deepdive.js and
   records.js. All figures come from /data.json so updating the picture is a
   data edit. */

const SVGNS = 'http://www.w3.org/2000/svg';
const el = (n, a = {}) => { const e = document.createElementNS(SVGNS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const $ = id => document.getElementById(id);

// An unknown amount or rate prints "Unknown", never $0, $NaN, NaN% or a
// crash: null, undefined, '', a non-numeric string, a boolean, an object and
// a non-finite number are all unknown. A finite number (or numeric string)
// formats as before. Each helper stays one self-contained line because the
// page tests lift these lines out of this file verbatim.
const money = n => ((typeof n === 'number' || (typeof n === 'string' && n.trim() !== '')) && Number.isFinite(Number(n))) ? (Number(n) < 0 ? '−$' : '$') + Math.round(Math.abs(Number(n))).toLocaleString('en-CA') : 'Unknown';
const money2 = (formatter => n => ((typeof n === 'number' || (typeof n === 'string' && n.trim() !== '')) && Number.isFinite(Number(n))) ? (Number(n) < 0 ? '−$' : '$') + formatter.format(Math.abs(Number(n))) : 'Unknown')(new Intl.NumberFormat('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pct = n => ((typeof n === 'number' || (typeof n === 'string' && n.trim() !== '')) && Number.isFinite(Number(n))) ? Number(n).toFixed(2) + '%' : 'Unknown';
// The one HTML escape for page renderers. Every data-derived string that
// reaches innerHTML goes through it, in text and in double-quoted attribute
// values alike: labels, payees, category names, notes, plan prose and ids.
// Lunch Money names and bank descriptions are outside text, so a quote or an
// angle bracket must display as that character and never become markup.
// One line on purpose: node suites lift app.js helpers line by line.
const escapeHtml = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Reuse locale formatters during live scrubbing. These format the same input;
// they retain no date, money, publication or trust result between renders.
// Each helper is self-contained for the incumbent standalone renderers too.
const fmtDate = (formatter => iso => { const date = new Date(iso + 'T00:00:00'); return Number.isNaN(date.getTime()) ? 'Invalid Date' : formatter.format(date); })(new Intl.DateTimeFormat('en-CA', { day: 'numeric', month: 'short' }));
const fmtDateLong = (formatter => iso => { const date = new Date(iso + 'T00:00:00'); return Number.isNaN(date.getTime()) ? 'Invalid Date' : formatter.format(date); })(new Intl.DateTimeFormat('en-CA', { day: 'numeric', month: 'long' }));
// With the year: for a due date or horizon that may sit in the next calendar year.
const fmtDateFull = (formatter => iso => { const date = new Date(iso + 'T00:00:00'); return Number.isNaN(date.getTime()) ? 'Invalid Date' : formatter.format(date); })(new Intl.DateTimeFormat('en-CA', { day: 'numeric', month: 'long', year: 'numeric' }));

// Household YYYY-MM-DD only. A UTC timestamp prefix is not a household date
// (ACCOUNT_FACTS / Forecast.financialDate). Never invent one from fetch time.
function chipIsoDate(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

// Overlay spending evidence date from the actuals packet. Prefer coverage
// through the posted window, else the packet observation household date.
// Never fetchedAt, and never overlay observedAsOf (that is the balance /
// opening observation date, not spending coverage).
function liveSpendingEvidenceDate(overlay) {
  if (!overlay || typeof overlay !== 'object') return null;
  const actuals = overlay.currentPeriodActuals;
  return chipIsoDate(actuals && actuals.coverageThrough)
    || chipIsoDate(actuals && actuals.observationAsOf);
}

// Presentation of the original complete observation instant, never fetch/serve time.
function formatCompleteRefreshTime(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', ...oldTablesZone(value) }).format(new Date(value))
    : 'date/time unavailable';
}

// Shared #asof chip. Distinguishes Forecast as-of, periods.json historical
// spending, and live overlay spending evidence. Presentation of published
// dates only — not a spending calculator.
function formatSiteAsOfChip(data, periods) {
  const asOf = data && data.meta && chipIsoDate(data.meta.asOf);
  let text = 'As at ' + (asOf ? fmtDateLong(asOf) : '');
  const historyAsOf = periods && chipIsoDate(periods.asOf);
  if (historyAsOf && historyAsOf !== asOf) {
    text += ' · historical spending through ' + fmtDateLong(historyAsOf);
  }
  // scripts/periods.js counts posted rows it could not read; their spending
  // is missing from the history, so it is never shown as complete.
  const malformed = periods && periods.source && Number(periods.source.malformedTransactions);
  if (malformed > 0) {
    text += ' · historical spending incomplete (' + malformed
      + (malformed === 1 ? ' transaction' : ' transactions') + ' could not be read)';
  }
  const overlay = data && data.liveOverlay;
  if (overlay?.retainedRefresh) {
    return text + ' · latest complete refresh ' + formatCompleteRefreshTime(overlay.retainedRefresh.observedAt) + ' · dated plan, not current balances';
  }
  if (overlay && overlay.applied) {
    const liveSpend = liveSpendingEvidenceDate(overlay);
    const observed = chipIsoDate(overlay.observedAsOf);
    if (liveSpend) {
      text += ' · live spending through ' + fmtDateLong(liveSpend);
    } else if (observed && observed !== asOf) {
      text += ' · live balances observed ' + fmtDateLong(observed);
    } else {
      text += ' · live Lunch Money overlay';
    }
  } else if (overlay && overlay.applied === false) {
    const opening = chipIsoDate(overlay.historicalOpeningAsOf) || asOf;
    text += opening
      ? ' · live overlay not applied · using the ' + fmtDateLong(opening) + ' opening'
      : ' · live overlay not applied';
  }
  return text;
}

/* ------------------------------------------------------------------ tooltip */
const tip = $('tip');
function showTip(e, html) {
  if (!tip) return;
  tip.innerHTML = html; tip.style.opacity = 1;
  const r = tip.getBoundingClientRect();
  let x = e.clientX + 14, y = e.clientY - r.height - 10;
  if (x + r.width > innerWidth - 8) x = e.clientX - r.width - 14;
  if (x < 8) x = 8;
  if (y < 8) y = e.clientY + 18;
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
}
const hideTip = () => { if (tip) tip.style.opacity = 0; };
addEventListener('scroll', hideTip, { passive: true });

/* ------------------------------------------------------------- breakpoint */
// App re-renders when the viewport crosses the phone breakpoint. The shared
// chart helpers that drew for it went with the Deep Dive page (#822).
const PHONE_MQ = '(max-width:640px)';

/* ------------------------------------------------------------------ maths */
// Nothing financial is decided here any more, and nothing new should be.
//
// This file is loaded by every page, which made it the most expensive place in
// the repository to hide a calculation: a figure computed here reaches the
// household from four pages at once and no node suite can reach it from any of
// them. Two lived here, the May 2027 renewal payment and the payoff modeller;
// both moved into the engine and were retired with their page.
//
// What is left below is formatting: it turns a number the engine decided into
// words, and decides nothing.

const fmtMonths = m => {
  if (!isFinite(m)) return 'never';
  if (m > 1200) return 'over 100 years';
  const y = Math.floor(m / 12), mo = Math.round(m % 12);
  if (y === 0) return `${mo} month${mo === 1 ? '' : 's'}`;
  return `${y} year${y === 1 ? '' : 's'}${mo ? ` ${mo} month${mo === 1 ? '' : 's'}` : ''}`;
};

/* ------------------------------------------------------------------ theme */
// Three states: auto (follow the OS), dark, light. Charts read their colours
// from CSS variables at render time, so a theme change means a re-render.
const THEME_KEY = 'hfd-theme';

// Only operation/generation correlation and bounded phase cross a restart. The HttpOnly
// signed cookie remains inaccessible here. A preview token is memory only.
// GATE-1 exception, opted-in compositions only: the prepared response's
// recovery secret crosses the restart WITH its marker, bound to the exact
// generation, so a later login in this browser can present it to the
// server's final recovery decision. It is never put in a URL, a log or an
// export; the server retains only its digest.
const SettlementSave = (() => {
  const KEY = 'atlas-settlement-pending-v1';
  const OP = /^operation-[a-f0-9]{32}$/;
  const GENERATION = /^generation-[a-f0-9]{32}$/;
  const HASH = /^[a-f0-9]{64}$/;
  const bootContexts = new WeakMap();
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const canLock = () => typeof globalThis.navigator?.locks?.request === 'function';
  function mutateMarker(action) {
    // localStorage has no compare-and-swap. Every writer/remover must use the
    // same origin-wide lock, including boot cleanup in a different tab.
    if (!canLock()) return Promise.reject(new Error('settlement-persistence'));
    return navigator.locks.request(KEY, { mode: 'exclusive' }, action);
  }
  function parsePending(raw) {
    if (raw === null) return null;
    if (typeof raw !== 'string' || raw.length > 256) throw new Error('settlement-reconciliation');
    const value = JSON.parse(raw);
    if (!record(value) || Object.keys(value).length
        !== 2 + (Object.hasOwn(value, 'generation') ? 1 : 0) + (Object.hasOwn(value, 'recoverySecret') ? 1 : 0)
      || !OP.test(value.operationId)
      || Object.hasOwn(value, 'generation') && !GENERATION.test(value.generation)
      // The recovery secret is only meaningful bound to its exact
      // generation; a secret without one, or a malformed one, is no marker.
      || Object.hasOwn(value, 'recoverySecret')
        && !(Object.hasOwn(value, 'generation') && HASH.test(value.recoverySecret))
      || !['preview', 'dispatched'].includes(value.phase)) throw new Error('settlement-reconciliation');
    return value;
  }
  const pending = () => parsePending(localStorage.getItem(KEY));
  async function attestPreactivation(signal) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(abort, 20000);
    try {
      const response = await fetch('/settlement/capability', { credentials: 'same-origin', cache: 'no-store',
        redirect: 'error', headers: { 'X-Atlas-Settlement': 'same-origin' }, signal: controller.signal });
      if (controller.signal.aborted || response.status !== 200 || response.redirected !== false
        || new URL(response.url).origin !== location.origin) throw new Error('settlement-reconciliation');
      const value = await response.json();
      if (controller.signal.aborted || !record(value) || Object.keys(value).length !== 2 || value.status !== 'inactive'
        || value.bootClassification !== 'preactivation-only') throw new Error('settlement-reconciliation');
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  }
  function persist(operationId, phase, generation, recoverySecret) {
    return mutateMarker(() => {
      const previous = pending();
      if (!GENERATION.test(generation)) throw new Error('settlement-reconciliation');
      if (recoverySecret !== undefined && !HASH.test(recoverySecret)) throw new Error('settlement-reconciliation');
      // A prepared response cannot replace any existing operation or roll a
      // dispatched marker back to preview. Only its own live preview advances.
      if (phase === 'preview' ? previous !== null
        : phase !== 'dispatched' || previous?.operationId !== operationId || previous.generation !== generation || previous.phase !== 'preview')
        throw new Error('settlement-reconciliation');
      // The secret, when the composition issued one, is written with the
      // marker in BOTH phases and covered by the same read-back verify:
      // a marker that did not durably retain it prevents dispatch.
      const raw = JSON.stringify({ operationId, phase, generation,
        ...(recoverySecret ? { recoverySecret } : {}) });
      localStorage.setItem(KEY, raw);
      if (localStorage.getItem(KEY) !== raw) throw new Error('settlement-persistence');
    });
  }
  async function acknowledgeNoEffect(outcome, operationId, generation, previewToken) {
    // Correlation is not authority. Only the controller's postauthorized exact
    // generation proof can reach cleanup; no reason-string interpretation.
    if (!record(outcome) || Object.keys(outcome).length !== 4 || outcome.status !== 'not-applied'
      || outcome.operationId !== operationId || outcome.generation !== generation
      || outcome.previewToken !== previewToken || !GENERATION.test(generation)) return false;
    return mutateMarker(() => {
      const current = pending();
      // Legacy two-field dispatched markers are receipt-recovery-only.
      if (current?.operationId !== operationId || current.generation !== generation
        || current.phase !== 'dispatched') return false;
      localStorage.removeItem(KEY);
      if (localStorage.getItem(KEY) !== null) throw new Error('settlement-persistence');
      return true;
    });
  }
  async function post(path, body, signal) {
    const timeout = new AbortController();
    const abort = () => timeout.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    const timer = setTimeout(abort, 20000);
    try {
      const response = await fetch('/settlement/' + path, { method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Atlas-Settlement': 'same-origin' },
        body: JSON.stringify(body), signal: timeout.signal });
      if (!response.ok) throw new Error('settlement-reconciliation');
      const value = await response.json();
      if (!record(value) || typeof value.status !== 'string') throw new Error('settlement-reconciliation');
      return value;
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  }
  function completeData(data) {
    return record(data) && record(data.plan) && record(data.meta)
      && record(data.plan.defaults) && record(data.plan.startingCash)
      && ['income', 'bills', 'obligations', 'commitments'].every(k => Array.isArray(data.plan[k]))
      && Array.isArray(data.debts);
  }
  async function initialData(ordinary, signal, attempt) {
    let raw;
    // Only the actual storage access may use the preactivation exception.
    // Readable malformed/dispatched markers and later reconciliation failures
    // never fall back through this branch.
    try { raw = localStorage.getItem(KEY); }
    catch {
      try { await attestPreactivation(signal); }
      catch { throw new Error('settlement-reconciliation'); }
      return ordinary();
    }
    let marker;
    try { marker = parsePending(raw); } catch { throw new Error('settlement-reconciliation'); }
    // The optimistic read may already be stale. Inspect and abandon only the
    // CURRENT preview under the same lock that guards confirm dispatch.
    if (marker?.phase === 'preview') {
      const operationId = marker.operationId;
      const generation = marker.generation;
      marker = await mutateMarker(() => {
        const current = pending();
        if (current?.operationId !== operationId || current.generation !== generation || current.phase !== 'preview') return current;
        localStorage.removeItem(KEY);
        return null;
      });
    }
    if (!marker) return ordinary({ early: true });
    if (marker.phase !== 'dispatched') throw new Error('settlement-reconciliation');
    const outcome = await post('outcome', { operationId: marker.operationId,
      ...(marker.generation ? { generation: marker.generation } : {}),
      ...(marker.recoverySecret ? { recoverySecret: marker.recoverySecret } : {}) }, signal);
    if (record(outcome) && Object.keys(outcome).length === 3 && outcome.status === 'not-applied'
      && outcome.operationId === marker.operationId && outcome.generation === marker.generation
      && GENERATION.test(marker.generation)) {
      const data = await ordinary();
      // Observation headers and base-only/unavailable packets cannot release
      // reconciliation. This is the single ordinary acquisition/attachment.
      if (!completeData(data) || data.settlementEvidenceStatus?.status !== 'qualified'
        || !record(data.settlementEvidence))
        throw new Error('settlement-reconciliation');
      bootContexts.set(attempt, { marker, data, status: 'not-applied' });
      return data;
    }
    if (outcome.status !== 'committed' || outcome.operationId !== marker.operationId)
      throw new Error('settlement-reconciliation');
    const view = await post('publication', { operationId: marker.operationId,
      ...(marker.recoverySecret
        ? { generation: marker.generation, recoverySecret: marker.recoverySecret } : {}) }, signal);
    if (view.status !== 'committed' || !['included', 'unavailable'].includes(view.publication)
      || !record(view.data) || !record(view.data.plan) || !record(view.data.meta)
      || !record(view.data.plan.defaults) || !record(view.data.plan.startingCash)
      || !['income', 'bills', 'obligations', 'commitments'].every(k => Array.isArray(view.data.plan[k]))
      || !Array.isArray(view.data.debts)
      || view.data.settlementEvidenceStatus?.status !== (view.publication === 'included' ? 'qualified' : 'unavailable')
      || view.publication === 'included' && !record(view.data.settlementEvidence)
      || view.publication === 'unavailable' && Object.hasOwn(view.data, 'settlementEvidence')) {
      throw new Error('settlement-reconciliation');
    }
    bootContexts.set(attempt, { marker, data: view.data, status: view.publication });
    return view.data;
  }
  async function publishInitial(attempt, data, publish) {
    const context = bootContexts.get(attempt);
    const install = () => {
      if (!attempt.current() || attempt.signal.aborted) throw new Error('settlement-reconciliation');
      publish();
    };
    if (context?.status !== 'not-applied') { install(); return; }
    return mutateMarker(() => {
      const current = pending();
      if (!attempt.current() || attempt.signal.aborted || data !== context.data
        || current?.phase !== 'dispatched' || current.operationId !== context.marker.operationId
        || current.generation !== context.marker.generation) throw new Error('settlement-reconciliation');
      // Removal/readback and synchronous publication share exclusion, not a
      // transaction. A storage error never permits publication or rollback.
      localStorage.removeItem(KEY);
      if (localStorage.getItem(KEY) !== null) throw new Error('settlement-persistence');
      install();
    });
  }
  async function initialized(attempt) {
    const bootPublication = bootContexts.get(attempt);
    // Called only AFTER DATA installation, once-hooks and render complete.
    if (bootPublication?.status === 'included') {
      const operationId = bootPublication.marker.operationId;
      const generation = bootPublication.marker.generation;
      await mutateMarker(() => {
        const marker = pending();
        if (marker?.operationId === operationId && marker.generation === generation && marker.phase === 'dispatched') localStorage.removeItem(KEY);
      });
    }
    if (bootPublication?.status === 'unavailable') {
      const message = document.createElement('p');
      message.setAttribute('data-settlement-recovery', '');
      message.textContent = 'Saved; view unavailable. ';
      const retry = document.createElement('button'); retry.type = 'button';
      retry.textContent = 'Check saved view'; retry.onclick = () => location.reload();
      message.append(retry); document.querySelector('.wrap')?.prepend(message);
    }
  }
  function mount(source) {
    if (!source || source.querySelector('[data-settlement-assignment]')) return;
    const panel = document.createElement('section');
    panel.setAttribute('data-settlement-assignment', '');
    source.append(panel);
    const text = value => { panel.textContent = value; };
    const button = (label, action) => {
      const node = document.createElement('button'); node.type = 'button'; node.textContent = label;
      node.onclick = action; panel.append(node); return node;
    };
    const recover = () => {
      text('Assignment outcome needs reconciliation. No new confirmation is available. ');
      button('Check saved view', () => location.reload());
    };
    fetch('/settlement/capability', { credentials: 'same-origin', cache: 'no-store' })
      .then(r => r.ok ? r.json() : null).then(capability => {
        if (capability?.status !== 'active') return;
        if (!canLock()) { text('Assignment controls unavailable.'); return; }
        if (pending()) { recover(); return; }
        button('Assign a recorded payment', async event => {
          event.currentTarget.disabled = true;
          try {
            if (pending()) { recover(); return; }
            const catalogue = await post('selections', {});
            if (catalogue.status !== 'available' || !Array.isArray(catalogue.transactions)
              || !Array.isArray(catalogue.commitments)) throw new Error('catalogue');
            text('Choose a recorded payment and planned cost. Eligibility is checked at preview and confirmation.');
            const select = (label, rows) => {
              const field = document.createElement('label'); field.textContent = label;
              const node = document.createElement('select'); node.setAttribute('aria-label', label);
              for (const row of rows) {
                const option = document.createElement('option'); option.value = row.handle;
                option.textContent = row.label; node.append(option);
              }
              field.append(node); panel.append(field); return node;
            };
            const payment = select('Recorded payment', catalogue.transactions);
            const goal = select('Planned cost', catalogue.commitments);
            const label = document.createElement('label'); label.textContent = 'Amount to assign (CAD)';
            const amount = document.createElement('input'); amount.type = 'text'; amount.inputMode = 'decimal';
            amount.setAttribute('aria-label', 'Amount to assign (CAD)'); label.append(amount); panel.append(label);
            const message = document.createElement('p'); message.setAttribute('role', 'status'); panel.append(message);
            button('Preview assignment', async event => {
              if (!/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(amount.value)) {
                message.textContent = 'Enter a positive CAD amount with at most two decimal places.'; return;
              }
              const [whole, fraction = ''] = amount.value.split('.');
              const assignedCents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
              if (!Number.isSafeInteger(assignedCents) || assignedCents <= 0) return;
              event.currentTarget.disabled = true;
              const operationId = 'operation-' + [...crypto.getRandomValues(new Uint8Array(16))]
                .map(x => x.toString(16).padStart(2, '0')).join('');
              try {
                if (pending()) { recover(); return; }
                const preview = await post('prepare', { operationId,
                  selection: { transaction: payment.value, commitment: goal.value }, assignedCents });
                if (preview.status !== 'prepared' || preview.operationId !== operationId
                  || !/^[a-f0-9]{64}$/.test(preview.previewToken) || preview.assignedCents !== assignedCents
                  || !GENERATION.test(preview.generation)
                  || Object.hasOwn(preview, 'recoverySecret') && !HASH.test(preview.recoverySecret)
                  || preview.currency !== 'cad' || !Number.isSafeInteger(preview.expiresAt)
                  || typeof preview.date !== 'string' || !record(preview.labels)) throw new Error('preview');
                await persist(operationId, 'preview', preview.generation, preview.recoverySecret);
                text('Assign ' + money2(preview.assignedCents / 100) + ' ' + preview.currency.toUpperCase()
                  + ' from ' + preview.labels.payment + ' (' + preview.date + ') to ' + preview.labels.goal
                  + '. Preview expires ' + new Date(preview.expiresAt).toISOString() + '. ');
                button('Confirm assignment', async event => {
                  event.currentTarget.disabled = true;
                  // Failure to persist or verify the marker PREVENTS dispatch.
                  try { await persist(operationId, 'dispatched', preview.generation, preview.recoverySecret); }
                  catch { text('Confirmation was not sent: pending state could not be saved. Reload to continue.'); return; }
                  try {
                    const outcome = await post('confirm', { operationId, previewToken: preview.previewToken,
                      generation: preview.generation, confirmed: true });
                    if (outcome.status === 'committed' && outcome.operationId === operationId) { location.reload(); return; }
                    if (await acknowledgeNoEffect(outcome, operationId, preview.generation, preview.previewToken)) {
                      text('Not saved. No assignment was recorded. Reload to continue. ');
                      button('Reload current view', () => location.reload()); return;
                    }
                  } catch { /* A possibly dispatched request is unresolved. */ }
                  recover();
                });
              } catch { text('Preview unavailable. No confirmation was sent. Reload to start again.'); }
            });
          } catch { text('Recorded payment selections unavailable. Reload to try again.'); }
        });
        button('Withdraw an assignment', async event => {
          event.currentTarget.disabled = true;
          try {
            if (pending()) { recover(); return; }
            const catalogue = await post('assignments', {});
            if (catalogue.status !== 'available' || !Array.isArray(catalogue.assignments)) throw new Error('catalogue');
            if (!catalogue.assignments.length) { text('No active assignments are available to withdraw.'); return; }
            text('Choose the whole assignment to withdraw. Recorded reversals remain; this does not move money.');
            const label = document.createElement('label'); label.textContent = 'Existing assignment';
            const select = document.createElement('select'); select.setAttribute('aria-label', 'Existing assignment');
            for (const row of catalogue.assignments) {
              if (typeof row.label !== 'string' || typeof row.date !== 'string' || row.currency !== 'cad'
                || !Number.isSafeInteger(row.assignedCents) || row.assignedCents <= 0
                || !/^assignment-[a-f0-9]{32}$/.test(row.handle)) throw new Error('catalogue');
              const option = document.createElement('option'); option.value = row.handle;
              option.textContent = row.label + ' · ' + money2(row.assignedCents / 100) + ' CAD · ' + row.date;
              select.append(option);
            }
            label.append(select); panel.append(label);
            button('Preview withdrawal', async event => {
              event.currentTarget.disabled = true;
              const operationId = 'operation-' + [...crypto.getRandomValues(new Uint8Array(16))]
                .map(x => x.toString(16).padStart(2, '0')).join('');
              try {
                if (pending()) { recover(); return; }
                const preview = await post('prepare-withdrawal', { operationId, assignmentHandle: select.value });
                if (preview.status !== 'prepared' || preview.operationId !== operationId
                  || !/^[a-f0-9]{64}$/.test(preview.previewToken) || preview.currency !== 'cad'
                  || !GENERATION.test(preview.generation)
                  || Object.hasOwn(preview, 'recoverySecret') && !HASH.test(preview.recoverySecret)
                  || !Number.isSafeInteger(preview.assignedCents) || preview.assignedCents <= 0
                  || !Number.isSafeInteger(preview.expiresAt) || typeof preview.date !== 'string'
                  || typeof preview.labels?.goal !== 'string') throw new Error('preview');
                await persist(operationId, 'preview', preview.generation, preview.recoverySecret);
                text('Withdraw the whole assignment of ' + money2(preview.assignedCents / 100)
                  + ' CAD to ' + preview.labels.goal + ' (' + preview.date + '). This does not move money;'
                  + ' recorded reversals remain. A new assignment requires a separate confirmation. Preview expires '
                  + new Date(preview.expiresAt).toISOString() + '. ');
                button('Confirm withdrawal', async event => {
                  event.currentTarget.disabled = true;
                  try { await persist(operationId, 'dispatched', preview.generation, preview.recoverySecret); }
                  catch { text('Confirmation was not sent: pending state could not be saved. Reload to continue.'); return; }
                  try {
                    const outcome = await post('confirm', { operationId, previewToken: preview.previewToken,
                      generation: preview.generation, confirmed: true });
                    if (outcome.status === 'committed' && outcome.operationId === operationId) { location.reload(); return; }
                    if (await acknowledgeNoEffect(outcome, operationId, preview.generation, preview.previewToken)) {
                      text('Not saved. No withdrawal was recorded. Reload to continue. ');
                      button('Reload current view', () => location.reload()); return;
                    }
                  } catch { /* Possibly dispatched withdrawal remains unresolved. */ }
                  recover();
                });
              } catch { text('Withdrawal preview unavailable. No confirmation was sent. Reload to start again.'); }
            });
          } catch { text('Assignments unavailable. Reload to try again.'); }
        });
      }).catch(() => text('Assignment controls unavailable.'));
  }
  // An ordinary refresh must not race a settlement started in this or
  // another tab, nor clear or recover a marker on its own.
  async function publishBackground(publish) {
    try {
      const install = () => { if (!pending()) publish(); };
      if (canLock()) await mutateMarker(install);
      else install();
    } catch { /* An unsettled or unreadable view keeps its existing data. */ }
  }
  return { initialData, publishInitial, initialized, publishBackground, mount };
})();

function applyTheme(mode) {
  if (mode === 'light' || mode === 'dark') {
    document.documentElement.setAttribute('data-theme', mode);
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  const btn = $('theme-btn');
  if (btn) btn.textContent = 'Theme: ' + (mode === 'light' ? 'Light' : mode === 'dark' ? 'Dark' : 'Auto');
}

/* ------------------------------------------------------------------ tables */
// A table with three or more columns cannot be read on a phone through a
// sideways scroll. Give every body cell its column heading as `data-label`
// and mark the table `stackable`; styles.css turns each row into a short
// labelled block below 640px and ignores the attribute above it. Presentation
// only: no cell text changes. Two-column tables already fit and are left alone.
function labelStackableTables(root = document) {
  for (const table of root.querySelectorAll('.scroll table')) {
    if (table.classList.contains('wk-table') || table.classList.contains('cal')) continue;
    const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
    if (heads.length < 3) continue;
    table.classList.add('stackable');
    for (const tr of table.querySelectorAll('tbody tr')) {
      let col = 0;
      for (const td of tr.children) {
        if (!td.hasAttribute('data-label') && heads[col]) td.setAttribute('data-label', heads[col]);
        col += Math.max(1, Number(td.getAttribute('colspan')) || 1);
      }
    }
  }
}

function watchStackableTables() {
  if (!document.body || typeof document.querySelectorAll !== 'function') return;
  labelStackableTables();
  if (typeof MutationObserver === 'undefined') return;
  const defer = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : fn => setTimeout(fn, 16);
  let queued = false;
  const run = () => { queued = false; labelStackableTables(); };
  new MutationObserver(() => {
    if (!queued) { queued = true; defer(run); }
  }).observe(document.body, { childList: true, subtree: true });
}

// Going Back, a browser may read this page anew but take its scripts from its own store without asking (#2512). They can be
// trusted when a load that asked about every one of them had ended, for this page's release, before this load began. If not,
// the page asks about each of them and is loaded once more before it reads or shows anything. What cuts that short (a slow
// line, no connection, another tab at the same moment) leaves no note, so the next Back does it again. The asking has one
// limit in all: past it, or after any failure, `goOn` starts this same page as it always has, with its timeout and Retry.
function reloadsForItsScripts(goOn) {
  try {
    const release = / ([0-9a-f]{7})$/i.exec(document.querySelector('.running-build').textContent.trim())[1].toLowerCase();
    const back = performance.getEntriesByType('navigation')[0].type === 'back_forward', began = Date.now() - performance.now();
    const [asked, ended] = (localStorage.getItem('atlas-scripts-build') || '').split(' ');
    if (back && asked === release && ended < began) return false;
    localStorage.setItem('atlas-scripts-build', ''); // A store that keeps nothing throws here, and the page opens as it always has.
    const note = () => localStorage.setItem('atlas-scripts-build', release + ' ' + Date.now());
    if (!back) { addEventListener('load', note); return false; }
    const stop = new AbortController();
    let over = false, limit = null;
    const done = renewed => {
      if (over) return;
      over = true;
      clearTimeout(limit);
      if (renewed) return location.reload();
      stop.abort();
      goOn();
    };
    limit = setTimeout(() => done(false), 5000); // From now, not from `load`: a file that never ends holds `load` back too.
    const ask = script => fetch(script.src, { cache: 'no-cache', signal: stop.signal }).then(answer => { if (!answer.ok) throw answer; });
    addEventListener('load', () => { if (!over) Promise.all([...document.scripts].filter(script => script.src).map(ask))
      .then(() => { if (!over) { note(); done(true); } }).catch(() => done(false)); });
    return true;
  } catch { return false; } // Without a release, storage or timing the page opens as it always has.
}

// What the top line of the Budget page says about a refresh (owner, Dale, 2026-12-29: "there must be a better way" than a bar over
// the page): 'updating', 'failed', or nothing. stack-shell.js draws it beside the arrow and hears of a change through refreshTold.
let refreshSays = null, refreshTold = () => {};
function sayRefresh(says) {
  refreshSays = says;
  const page = document.documentElement;
  if (says) page?.setAttribute?.('data-refresh-says', says); else page?.removeAttribute?.('data-refresh-says');
  refreshTold();
}
// A newer Atlas is waiting: the arrow, with a green dot, loads it. True when it is this that the tap was for.
let newerWaits = false;
function loadNewerAtlas() {
  if (!newerWaits) return false;
  // Only what stands in the message field is kept over the reload (stack-shell.js keepDraft); nothing that was sent or tapped is.
  const typed = document.getElementById('money-msg')?.value?.trim();
  const asks = [window.AtlasMoneyUnsettled?.() && 'Money has not answered every message yet, and one that did not arrive would have to be written again.',
    typed && 'What you are writing to Money stays in the chat.',
    document.documentElement.classList.contains('stack-sheet-open') && 'The open list will close.'].filter(Boolean);
  if (asks.length && !confirm(asks.join(' ') + ' Load the new version of Atlas now?')) return true;
  location.reload();
  return true;
}

// A resumed Budget document can keep earlier scripts even with no-store HTTP
// responses. Compare its response-bound build label with the incumbent HTML;
// never replace that label with the probe's identity or refresh financial data.
function watchBudgetRelease() {
  const buildFrom = doc => {
    const text = doc.querySelector('.running-build')?.textContent;
    return /^Running (?:commit |PR #[1-9]\d* \u00b7 )([0-9a-f]{7})$/i.exec(typeof text === 'string' ? text.trim() : '')?.[1].toLowerCase();
  };
  const loadedBuild = buildFrom(document);
  if (!loadedBuild) return; // Only Budget has a response-bound build identity.
  let inFlight = false, lastCheck = -Infinity, hidden = document.visibilityState === 'hidden';
  let notice = null;
  async function checkRelease() {
    if (document.visibilityState === 'hidden' || inFlight || Date.now() - lastCheck < 15000) return;
    inFlight = true;
    lastCheck = Date.now();
    const controller = new AbortController();
    // Render's free instance may need about a minute to wake. Keep the open
    // document usable while waiting; a missed deadline is still non-destructive.
    const timeout = setTimeout(() => controller.abort(), 60000);
    try {
      // HTML only: no /data.json request and no provider observation. A login
      // redirect, timeout, offline/error or unknown identity leaves this page.
      const response = await fetch('/index.html', { credentials: 'same-origin',
        cache: 'no-store', redirect: 'error', signal: controller.signal });
      if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return;
      const currentBuild = buildFrom(new DOMParser().parseFromString(await response.text(), 'text/html'));
      if (!currentBuild) return;
      if (currentBuild === loadedBuild) { notice?.remove(); notice = null; newerWaits = false; refreshTold(); return; }
      if (notice) return;
      // For a screen reader; everyone else sees the dot at the arrow. Does not remount views, close sheets or move focus.
      notice = document.createElement('p');
      notice.className = 'app-release-said';
      notice.setAttribute('data-app-release', '');
      notice.setAttribute('role', 'status');
      document.body.append(notice);
      notice.textContent = 'A new version of Atlas is ready. The refresh button at the top loads it.';
      newerWaits = true;
      refreshTold();
    } catch { /* An unavailable release check does not change app/data/auth state. */ }
    finally { clearTimeout(timeout); inFlight = false; }
  }
  addEventListener('pageshow', event => { if (event.persisted) checkRelease(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hidden = true;
    else if (hidden) { hidden = false; checkRelease(); }
  });
}

// A page left open past the household day (America/Vancouver, the same day the
// figures are dated in) must not keep saying "Now" for yesterday's evidence. It never
// reloads, and while nobody is there it never fetches (no unattended read): when the day
// changes it marks itself dated instead (the chip reads "As of <the day it loaded>") and
// shows a notice with a Reload button. On return it checks the newest reading the
// server already holds, in place (#2806 line 9); it never starts a refresh. The
// minute timer only reads the clock. The compared day is read from the clock.
function householdDayNow() {
  try { return householdDayOf(new Date()); } catch { return null; }
}
// British Columbia stays seven hours behind UTC and no longer goes back an hour in November. A phone whose time tables are older than that still
// does (#2562), and tells so by New Year's midnight of 2027, which it puts at 11 p.m. the day before. On such a phone the seven hours are asked
// for by name from November 1, 2026 on: this is laid over the household's zone. Every other phone keeps its own tables, and nothing is laid over.
const phoneTablesTooOld = (() => {
  try {
    const hour = timeZone => new Intl.DateTimeFormat('en-CA', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(new Date('2027-01-01T07:00:00Z'));
    return Number(hour('America/Vancouver')) === 23 && Number(hour('Etc/GMT+7')) === 0;
  } catch { return false; }
})();
function oldTablesZone(value) {
  return phoneTablesTooOld && new Date(value) >= Date.UTC(2026, 10, 1) ? { timeZone: 'Etc/GMT+7' } : null;
}
// The household's calendar day of an instant, 'YYYY-MM-DD'.
function householdDayOf(value) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Vancouver', year: 'numeric', month: '2-digit', day: '2-digit', ...oldTablesZone(value) }).format(new Date(value));
}
// A page left open past the household day is OLD, not current. It must never reload, nor fetch while
// nobody is there (the period-close rule: no unattended read), so it marks itself dated instead: the
// current-period chip reads "As of <the day it loaded>", and a visible notice offers a Reload
// button. Only a person's click reloads. The compared day is the clock's, never the served data's.
function markPageDated(loadedDay) {
  try {
    const root = typeof document !== 'undefined' && document.documentElement;
    if (!root || typeof root.setAttribute !== 'function') return;
    root.setAttribute('data-page-day-passed', loadedDay);
    if (typeof document.dispatchEvent === 'function' && typeof Event === 'function')
      document.dispatchEvent(new Event('atlas-page-dated'));
    const label = new Date(loadedDay + 'T12:00:00Z').toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    // A chip that already reads a dated "As of" keeps its older evidence day.
    const chip = typeof document.querySelector === 'function' ? document.querySelector('.blend-now') : null;
    if (chip && !chip.hasAttribute('data-blend-now-dated')) {
      chip.textContent = 'As of ' + label;
      chip.setAttribute('data-blend-now-dated', loadedDay);
    }
    if (typeof document.createElement !== 'function' || !document.body || typeof document.body.insertBefore !== 'function'
        || (typeof document.querySelector === 'function' && document.querySelector('[data-page-day-notice]'))) return;
    const notice = document.createElement('div');
    notice.className = 'note-box page-day-notice';
    notice.setAttribute('role', 'status');
    notice.setAttribute('data-page-day-notice', loadedDay);
    notice.append(document.createTextNode('This page is from ' + label + '. '));
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.setAttribute('data-page-day-reload', '');
    reload.textContent = 'Reload for today';
    // It asks first: unsaved input would be cleared.
    reload.addEventListener('click', () => {
      if (typeof confirm !== 'function' || confirm('Reload now? Unsaved input and pending work on this page will be cleared. Cancel to finish it first.')) location.reload();
    });
    notice.append(reload);
    document.body.insertBefore(notice, document.body.firstChild);
  } catch { /* the notice is a courtesy; the page is already correct without it */ }
}
// #1718 item 1 (OD-068): Lunch Money gives one bank update a day, so a reading the page shows as current ("Now")
// stays current through the household day after its balance day; a reload then brings the same reading back as Now.
// The tab therefore marks itself dated only once the clock is past that day as well, so it never calls a page old
// that a reload would show as Now. `currentEvidenceDay` returns the balance day of the reading the page shows as
// current, or null (no current reading): then the day it loaded is the limit, as before.
// The balance day of the reading the page shows as current ("Now"): an applied live overlay that is not a retained
// or dated view (plan.js marks any retained view "As of <day>", never Now). Anything else has no current reading.
function shownCurrentDay(data) {
  const overlay = data && data.liveOverlay;
  const day = overlay && overlay.applied === true && !overlay.retainedRefresh && data.meta ? data.meta.asOf : null;
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}
// The shown reading's balance day, only when the next household day is still in the same pay period (Forecast's own
// calendar). On payday a reload with the same reading opens the new pay period and its actions, so the open tab's
// ended period must not stay current into it; then, or when the calendar cannot say, the reading does not extend.
function extendableCurrentDay(data, forecast) {
  const day = shownCurrentDay(data);
  const next = day && dayAfter(day);
  if (!next || !forecast || typeof forecast.spendingCycle !== 'function') return null;
  try {
    const shown = forecast.spendingCycle(data.plan, day), following = forecast.spendingCycle(data.plan, next);
    return shown && following && typeof shown.start === 'string' && shown.start === following.start ? day : null;
  } catch { return null; }
}
function dayAfter(day) {
  const at = Date.parse(day + 'T12:00:00Z');
  return Number.isFinite(at) ? new Date(at + 86400000).toISOString().slice(0, 10) : null;
}
function currentThrough(loadedDay, evidenceDay) {
  const next = typeof evidenceDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(evidenceDay) && evidenceDay <= loadedDay
    ? dayAfter(evidenceDay) : null;
  return next && next > loadedDay ? next : loadedDay;
}
// The page's own draw says which period it shows as the running one (its last day) and from which reading (stack-shell.js).
let periodDrawn = () => {};
function watchHouseholdDay(currentEvidenceDay, comeBack) {
  let loadedDay = householdDayNow();
  if (!loadedDay) return;
  let marked = false, drawn = null, drawnEnd = null, lastBack = -Infinity;
  // A newer reading in the open page is what a reload would have brought: it is a page of today again (#2721). Not while the
  // period it shows as the running one is over.
  periodDrawn = (end, data) => {
    const day = householdDayNow(), first = !drawn;
    if (!day || !end || data === drawn) return;
    // The calendar may roll after a failed payday refresh even when the bank's old reading does not.
    // Its own evidence date still stands in the rendered figures. Only clear the old-page marker
    // when the newly drawn running period actually spans today, not for a redraw inside yesterday's period.
    const rolled = drawnEnd && day > drawnEnd && day <= end;
    drawn = data;
    drawnEnd = end;
    if (first || day > end) return;
    const evidence = shownCurrentDay(data);
    // A passive status can carry another old reading: drawing it does not turn its balance date into today.
    const valid = evidence && day <= currentThrough(evidence, extendableCurrentDay(data, typeof Forecast !== 'undefined' ? Forecast : null));
    if (!valid && !rolled) return;
    loadedDay = day;
    if (!marked) return;
    marked = false;
    document.documentElement.removeAttribute('data-page-day-passed');
    document.querySelector('[data-page-day-notice]')?.remove();
  };
  // Reads the clock only: it makes no request, so a hidden tab across midnight stays silent.
  const check = () => {
    const day = householdDayNow();
    let evidenceDay = null;
    try { evidenceDay = typeof currentEvidenceDay === 'function' ? currentEvidenceDay() : null; } catch { evidenceDay = null; }
    if (marked || !day || day <= currentThrough(loadedDay, evidenceDay)) return;
    marked = true;
    markPageDated(loadedDay);
  };
  // A person's return checks the server's existing reading, also inside a pay period when another device has refreshed.
  // A phone can emit visibilitychange, pageshow and focus together; only one status read belongs to that return.
  // The timer below only checks the clock.
  const back = () => {
    check();
    if (document.hidden || document.visibilityState === 'hidden' || typeof comeBack !== 'function') return;
    const now = Date.now();
    if (now >= lastBack && now - lastBack < 1000) return;
    lastBack = now;
    comeBack();
  };
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      // A real hidden-to-visible transition is another pickup, not another event in the same pickup.
      // Reset the burst guard while going away; the following focus/pageshow still coalesce with the return.
      if (document.visibilityState === 'hidden') lastBack = -Infinity;
      else if (document.visibilityState === 'visible') back();
    });
  }
  if (typeof addEventListener === 'function') {
    addEventListener('pageshow', event => { if (event.persisted) back(); });
    addEventListener('focus', () => back());
  }
  const timer = typeof setInterval === 'function' ? setInterval(check, 60000) : null;
  // A background timer must never hold a process open (headless harnesses boot this file).
  if (timer && typeof timer.unref === 'function') timer.unref();
}

/* ------------------------------------------------------------------ boot */
// Pages register render callbacks; the core fetches the data, applies the
// theme, and re-runs the callbacks whenever the theme changes.
const App = (() => {
  let DATA = null, PERIODS = null, HISTORY = null, publicationFailed = false;
  const hooks = [];   // re-run on every render (data arrival, theme change)
  const onceHooks = []; // run once when data arrives (control wiring)

  let afterLastDisplay = () => {};
  function rerender(unchangedFrom) {
    afterLastDisplay(DATA);
    if (!DATA || publicationFailed) return;
    for (const fn of hooks) fn(DATA, PERIODS, HISTORY, typeof unchangedFrom === 'string' ? unchangedFrom : null);
  }

  function setupTheme() {
    let mode = null;
    try { mode = localStorage.getItem(THEME_KEY); } catch { /* storage unavailable */ }
    if (mode !== 'light' && mode !== 'dark') mode = 'auto';
    applyTheme(mode);
    const btn = $('theme-btn');
    if (btn) btn.addEventListener('click', () => {
      mode = mode === 'auto' ? 'dark' : mode === 'dark' ? 'light' : 'auto';
      try { localStorage.setItem(THEME_KEY, mode); } catch { /* storage unavailable */ }
      applyTheme(mode);
      rerender();
    });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', rerender);
    matchMedia(PHONE_MQ).addEventListener('change', rerender);
  }

  // Scrollspy for in-page anchors, only where a nav asks for it.
  function setupSpy() {
    const nav = document.querySelector('.subnav[data-spy]');
    if (!nav) return;
    const links = [...nav.querySelectorAll('a[href^="#"]')];
    const sections = links.map(a => document.getElementById(a.getAttribute('href').slice(1))).filter(Boolean);
    if (!sections.length) return;
    let ticking = false;
    function update() {
      ticking = false;
      const probe = scrollY + 150;
      let current = sections[0];
      for (const s of sections) if (s.offsetTop <= probe) current = s;
      if (scrollY + innerHeight >= document.body.scrollHeight - 4) current = sections[sections.length - 1];
      for (const a of links) {
        if (a.getAttribute('href') === '#' + current.id) a.setAttribute('aria-current', 'true');
        else a.removeAttribute('aria-current');
      }
    }
    addEventListener('scroll', () => {
      if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }, { passive: true });
    update();
  }

  function boot(opts = {}) {
    // The loading screen of the page itself stays up until the reload, or until the renewal is given up.
    if (!opts.scriptsAsked && reloadsForItsScripts(() => boot({ ...opts, scriptsAsked: true }))) return;
    setupTheme();
    setupSpy();
    watchStackableTables();
    // The static boot treatment (index.html only) covers the pre-script
    // interval; from here the boot notice below owns the loading interval,
    // so the static layer never doubles or outlives it.
    const staticBoot = document.querySelector('.boot-static');
    if (staticBoot) staticBoot.remove();
    const wrap = document.querySelector('.wrap');
    const notice = document.createElement('div');
    notice.className = 'note-box';
    notice.setAttribute('role', 'status');
    // The stylesheet's hook for the full-screen boot overlay. An
    // attribute, not a class: load() rewrites className on every
    // attempt, and .note-box is shared with in-content plan.js boxes
    // that must never become overlays.
    notice.setAttribute('data-boot-notice', '');
    if (wrap) wrap.prepend(notice);
    // While the boot overlay owns the page, the shell behind it is
    // inert and aria-hidden, so keyboard and assistive interaction
    // cannot reach the covered controls; the notice itself — Cancel
    // while loading, Retry on the crit surface — is never in the list
    // and stays operable. The covered set is every top-level body
    // subtree — the header, plus page furniture that lives outside
    // .wrap (Talk's composer form is one) — with .wrap itself
    // descended one level because the notice lives inside it. Each
    // element's prior inert / aria-hidden state is captured here and
    // restored exactly by restoreShell(), which runs on the
    // successful resolution (the notice's only removal path).
    // Failure and cancel keep the inert shell until a retry succeeds.
    // A later Manual Refresh captures the restored shell again.
    // On index.html the same isolation is baked into the static
    // markup for the pre-script interval (inert + aria-hidden +
    // data-boot-inert on the header and each .wrap child). A
    // data-boot-inert element's baked state is boot's own, not the
    // element's: its captured prior state is the natural one (not
    // inert, no aria-hidden), so the restoration below returns the
    // shell to full interactivity on arrival — the baked marker is
    // consumed here and never restored.
    const shellState = [];
    let restoreShell = () => {};
    function isolateShell() {
      if (shellState.length) return;
      const shell = [];
      const covered = new Set();
      const cover = el => { if (el && !covered.has(el)) { covered.add(el); shell.push(el); } };
      cover(document.querySelector('.site-head'));
      // Index-based traversal rather than for..of over the children
      // collections: a live HTMLCollection is iterable, but a host
      // that exposes children as a merely array-like (or absent)
      // collection must not break boot — the covered set is the
      // same either way.
      const bodyChildren = document.body ? document.body.children : null;
      for (let i = 0; bodyChildren && i < bodyChildren.length; i++) {
        const el = bodyChildren[i];
        if (!el || !el.tagName || el.tagName === 'SCRIPT') continue;
        if (el === wrap) {
          const wrapChildren = el.children;
          for (let j = 0; wrapChildren && j < wrapChildren.length; j++) {
            if (wrapChildren[j] !== notice) cover(wrapChildren[j]);
          }
        } else cover(el);
      }
      const priorFocus = document.activeElement;
      for (const el of shell) {
        if (el.hasAttribute('data-boot-inert')) {
          shellState.push({ el, inert: false, ariaHidden: null });
          el.removeAttribute('data-boot-inert');
        } else {
          shellState.push({ el, inert: !!el.inert, ariaHidden: el.getAttribute('aria-hidden') });
        }
        el.inert = true;
        el.setAttribute('aria-hidden', 'true');
      }
      restoreShell = () => {
        for (const s of shellState) {
          s.el.inert = s.inert;
          if (s.ariaHidden === null) s.el.removeAttribute('aria-hidden');
          else s.el.setAttribute('aria-hidden', s.ariaHidden);
          // A baked-isolation wrapper (index.html's data-boot-wrap
          // divs, which carry the pre-script isolation for elements
          // whose own opening tags are pinned bare by static
          // contracts elsewhere in the repo) is boot's scaffolding,
          // not page structure: once restored like the others, it is
          // replaced by its contents, so the wrapped element returns
          // to its natural parentage exactly as if it had carried
          // the baked state itself.
          if (s.el.hasAttribute && s.el.hasAttribute('data-boot-wrap') && s.el.parentNode) {
            const parent = s.el.parentNode;
            while (s.el.firstChild) parent.insertBefore(s.el.firstChild, s.el);
            parent.removeChild(s.el);
          }
        }
        shellState.length = 0;
        if (priorFocus && priorFocus !== document.body && priorFocus.isConnected
          && typeof priorFocus.focus === 'function') {
          try { priorFocus.focus({ preventScroll: true }); } catch { /* focus target gone */ }
        }
      };
    }
    isolateShell();
    // Separate dated display; never installed into DATA, PERIODS, Quick or StackBlocks.
    let lastPanel = null, lastRecord = null, cacheTimer = null, expiryTimer = null, displayTurn = 0;
    const displayEnabled = document.querySelector?.('meta[name="atlas-last-display"][content="on"]');
    const freshView = data => data?.liveOverlay?.applied === true && (!data.liveOverlay.retainedRefresh
      || data.liveOverlay.currentPeriodActuals?.transactionCoverage === 'complete');
    function samePeriod(record) {
      const today = householdDayNow();
      return !!today && !!record && /^\d{4}-\d{2}-\d{2}$/.test(record.start) && /^\d{4}-\d{2}-\d{2}$/.test(record.end)
        && record.start <= today && today <= record.end;
    }
    function clearLastDisplay() {
      displayTurn++; clearTimeout(cacheTimer); clearTimeout(expiryTimer); cacheTimer = expiryTimer = null;
      lastPanel?.remove(); lastPanel = lastRecord = null;
      notice.removeAttribute('data-last-display-visible');
    }
    function decorateLastDisplay() {
      if (!lastPanel) return;
      if (!samePeriod(lastRecord) || freshView(DATA)) { clearLastDisplay(); return; }
      if (!notice.isConnected && wrap) wrap.prepend(notice);
      notice.setAttribute('data-last-display-visible',''); notice.append(lastPanel); isolateShell();
    }
    function showLastDisplay(record) {
      if (freshView(DATA) || !samePeriod(record) || !['calculated','estimated'].includes(record.trust)
        || !Array.isArray(record.values) || record.values.length !== 7 || !record.values.every(x=>typeof x==='number'&&Number.isFinite(x))
        || typeof record.at !== 'string' || !Number.isFinite(Date.parse(record.at))) return;
      const money = window.StackBlocks?.money;
      if (typeof money !== 'function') return;
      const labels = ['Total income','Bills','Budget','Mortgage','Credit','Savings items','Surplus after deductions'];
      const panel = document.createElement('section'); panel.className = 'last-display-panel';
      const title = document.createElement('p'); title.className = 'last-display-date';
      title.textContent = 'As of ' + new Intl.DateTimeFormat('en-CA',{timeZone:'America/Vancouver',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',...oldTablesZone(record.at)}).format(new Date(record.at));
      panel.append(title);
      const list = document.createElement('dl'); list.className = 'last-display-rows';
      for(let i=0;i<labels.length;i++) {
        if(i===5&&record.values[i]===0)continue;
        const name=document.createElement('dt'), amount=document.createElement('dd');
        name.textContent=labels[i];amount.textContent=money(record.values[i],{signed:i===6});
        if(i===6){name.className='last-display-surplus';amount.className='last-display-surplus';}
        list.append(name,amount);
      }
      panel.append(list);lastPanel=panel;lastRecord=record;decorateLastDisplay();
      const expire=()=>{if(!samePeriod(lastRecord)){clearLastDisplay();return;}expiryTimer=setTimeout(expire,1000);};
      expire();
    }
    function askLastDisplay(signal) {
      if(!displayEnabled||freshView(DATA)||lastPanel)return;
      const turn=++displayTurn, deadline=Date.now()+30000;
      const ask=async()=>{
        if(turn!==displayTurn||signal.aborted||freshView(DATA)||Date.now()>=deadline)return;
        try {
          const response=await fetch('/last-display.json',{credentials:'same-origin',cache:'no-store',redirect:'manual',signal});
          if(turn!==displayTurn||signal.aborted||freshView(DATA))return;
          if(response.status===401||response.type==='opaqueredirect'||response.redirected)return clearLastDisplay();
          if(response.status===200){const record=await response.json();if(turn===displayTurn&&!signal.aborted)showLastDisplay(record);if(lastPanel)return;}
        }catch(_){/* optional dated display */}
        if(turn===displayTurn&&!signal.aborted&&Date.now()<deadline)cacheTimer=setTimeout(ask,1000);
      };
      void ask();
    }
    afterLastDisplay=data=>{if(displayEnabled&&freshView(data))clearLastDisplay();};
    if(displayEnabled) document.addEventListener('visibilitychange',()=>{if(!document.hidden&&lastPanel&&!samePeriod(lastRecord))clearLastDisplay();});
    // Branded boot treatment: the brand mark — the same four-block
    // SVG as index.html's static layer, filled by the shared
    // .boot-mark-* classes in styles.css and animated there — over
    // the ATLAS wordmark. Purely decorative: the whole span is
    // aria-hidden and pointer-events disabled, so the notice stays
    // the single role="status" announcer and the text contract in
    // load() is untouched. The markup is one innerHTML string because
    // SVG elements cannot be built with createElement in an HTML
    // document; the string mirrors the static layer's markup in
    // index.html.
    const buildBootTreatment = () => {
      const treatment = document.createElement('span');
      treatment.className = 'boot-treatment';
      treatment.setAttribute('aria-hidden', 'true');
      treatment.setAttribute('data-boot-treatment', '');
      treatment.innerHTML = '<svg class="boot-blocks-mark boot-treatment-mark" viewBox="0 0 32 32" aria-hidden="true">'
        + '<rect width="32" height="32" rx="10" class="boot-mark-bg"/>'
        + '<rect x="7" y="7" width="8" height="11" rx="2.6" class="boot-mark-a"/>'
        + '<rect x="17" y="7" width="8" height="6" rx="2.6" class="boot-mark-b"/>'
        + '<rect x="7" y="20" width="8" height="5" rx="2.5" class="boot-mark-b"/>'
        + '<rect x="17" y="15" width="8" height="10" rx="2.6" class="boot-mark-c"/></svg>'
        + '<span class="boot-wordmark">ATLAS</span>';
      return treatment;
    };
    let loading = false, activeLoad = null;
    const refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.textContent = 'Manual Refresh';
    refresh.setAttribute('data-manual-refresh', '');
    const toolbar = document.querySelector('[data-atlas-toolbar]');
    if (toolbar) {
      // Re-home the incumbent button, including its single-flight refresh handler.
      refresh.className = 'atlas-toolbar-refresh';
      refresh.setAttribute('aria-label', 'Manual Refresh');
      refresh.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 9a7 7 0 1 0 0 6M19 4v5h-5"/></svg>';
      toolbar.append(refresh);
    } else {
      // Pages without the toolbar keep the plain button in the site header.
      const mount = document.querySelector('.site-head-inner') || document.querySelector('.site-head') || $('asof')?.parentNode;
      if (mount) {
        const controls = document.createElement('div');
        controls.className = 'observation-controls';
        controls.append(refresh);
        mount.classList?.add('has-observation-controls');
        mount.append(controls);
      }
    }
    // A page that has started never needs a refresh box, even while figures are still unavailable.
    // The top line and its arrow say it; the polite status is for a screen reader only. The boot/loading and true error
    // surfaces below are separate and still have their own Cancel/Retry buttons.
    function showRefreshNotice(message, says = 'failed') {
      if (wrap && !notice.isConnected) wrap.prepend(notice);
      notice.className = 'note-box';
      notice.setAttribute('data-said-above', '');
      notice.textContent = message + ' ';
      sayRefresh(says);
      decorateLastDisplay();
    }
    let follow = null;
    function cancelFollow() {
      if (!follow) return;
      clearTimeout(follow.timer);
      if (follow.offline) globalThis.removeEventListener?.('offline', follow.offline);
      if (follow.online) globalThis.removeEventListener?.('online', follow.online);
      follow.controller.abort();
      follow = null;
    }
    const completeView = view => view?.liveOverlay?.applied === true
      && view.liveOverlay.currentPeriodActuals?.transactionCoverage === 'complete';
    const weaker = (shown, data) => completeView(shown) && !completeView(data)
      && typeof shown.meta?.asOf === 'string' && shown.meta.asOf === data?.meta?.asOf;
    // The server has figures, but it has not read the saved pay periods since it started (#2797). Such a reading takes no complete picture
    // off the page. A page without figures takes it (stack-shell.js then leaves the running Surplus out). In both cases the page asks again
    // while somebody is there, without starting a refresh, until a reading with the saved periods stands.
    const periodsMissing = data => typeof window !== 'undefined' && window.StackBlocks?.periodsMissing?.(data) === true;
    // A provider-less cold shell also needs its independently saved periods.
    // This is not a fresh bank reading: the shell still withholds every unsaved
    // figure, and an existing live picture cannot be replaced by this route.
    const coldShell = data => data?.liveOverlay?.applied === false && data.liveOverlay.operatingPlan === 'unavailable'
      && !data.liveOverlay.observedAsOf && !data.liveOverlay.fetchedAt;
    const coldPeriodsMissing = data => coldShell(data) && data.periodHistoryStatus?.status === 'unavailable'
      && data.periodHistoryStatus.reason !== 'history-held' && !data.periodHistory;
    const coldPeriodsArrived = (shown, data) => coldPeriodsMissing(shown) && coldShell(data)
      && Array.isArray(data.periodHistory) && !data.periodHistoryStatus
      && shown.liveOverlay.calendarAsOf === data.liveOverlay.calendarAsOf
      && JSON.stringify(shown.plan) === JSON.stringify(data.plan);
    const readAt = data => Date.parse(data?.liveOverlay?.retainedRefresh?.observedAt || data?.liveOverlay?.fetchedAt);
    const mayReplace = (shown, data) => !periodsMissing(data) || shown?.liveOverlay?.applied !== true
      || (periodsMissing(shown) && readAt(data) > readAt(shown));
    const ASK_PERIODS_MS = 15000;
    let periodsOwed = false, periodsTimer = null;
    function awaitPeriods() {
      clearTimeout(periodsTimer);
      periodsTimer = null;
      if (!(periodsOwed || periodsMissing(DATA) || coldPeriodsMissing(DATA)) || publicationFailed) return;
      periodsTimer = setTimeout(async () => {
        if (!document.hidden) await comeBack();
        awaitPeriods();
      }, ASK_PERIODS_MS);
      periodsTimer?.unref?.(); // a harness without a browser ends all the same
    }
    // Somebody is back at the page (#2806 line 9). It only asks for the authenticated status, never a new provider observation.
    // The existing background installation leaves open lists and half-typed messages in place. A running job is followed, not started.
    let comingBack = false;
    async function comeBack(message = null) {
      if (follow?.quiet) { follow.wake(); return; }
      if (comingBack || loading || follow || !DATA || publicationFailed) return;
      comingBack = true;
      const previous = DATA, still = () => DATA === previous && !loading && !follow && !publicationFailed;
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 60000);
      const nothing = () => { if (message && still()) showRefreshNotice(message); };
      try {
        const response = await fetch('/data.json?refresh=status', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if ((response.redirected || response.type === 'opaqueredirect') && still()) clearLastDisplay();
        if (response.status === 401 && still()) {
          clearLastDisplay();
          isolateShell();
          notice.className = 'note-box is-loading';
          notice.textContent = 'Sign in to view Budget.';
          location.href = '/login';
          return;
        }
        if (!response.ok) { nothing(); return; }
        const running = response.headers?.get('X-Atlas-Refresh-State') === 'running';
        let data = await response.json();
        const overlay = data?.liveOverlay, kept = overlay?.retainedRefresh;
        if (still() && (overlay?.applied === true && overlay.operatingPlan !== 'unavailable' || coldPeriodsArrived(previous, data)) && !weaker(previous, data)
          && !(data.meta?.asOf < previous.meta?.asOf) && (!kept || Number.isFinite(Date.parse(kept.observedAt)))
          && mayReplace(previous, data)
          && (!Number.isFinite(readAt(previous)) || Number.isFinite(readAt(data)) && readAt(data) >= readAt(previous))
          && JSON.stringify(data) !== JSON.stringify(previous)) {
          data = await window.AtlasAnswerAside?.(data, PERIODS, controller.signal) || data;
          await SettlementSave.publishBackground(() => {
            if (!still()) return;
            periodsOwed = false;
            sayRefresh(null);
            DATA = data;
            const asof = $('asof');
            if (asof) asof.textContent = formatSiteAsOfChip(DATA, PERIODS);
            notice.remove(); // what an earlier refresh said is over
            rerender();
          });
        } else if (still() && !mayReplace(previous, data)) periodsOwed = true;
        if (loading || follow) return;
        if (running) followRefresh(DATA, message ? undefined : reason => (document.hidden ? showRefreshNotice(reason) : comeBack(reason)));
        else nothing();
      } catch { nothing(); /* No connection: the page stays marked, and asks when somebody comes back again. */ }
      finally { clearTimeout(timer); comingBack = false; if (!follow) awaitPeriods(); }
    }
    function followRefresh(previous, failed = showRefreshNotice, completed = null) {
      cancelFollow();
      const controller = new AbortController();
      const active = { controller, timer: null };
      follow = active;
      const deadline = Date.now() + 245000; // does not extend the server worker's 240s budget
      let delay = 500;
      const current = () => active === follow && !controller.signal.aborted && DATA === previous;
      const finish = (message, transport = false) => {
        const told = message && current();
        if (active === follow) { cancelFollow(); awaitPeriods(); }
        if (told) (transport ? showRefreshNotice : failed)(message);
      };
      const statusUnavailable = 'Refresh status could not be confirmed. This page has not been updated.';
      const connectionLost = 'Connection lost. This page has not been updated.';
      // A connection loss is not a provider failure. Two consecutive unanswered status reads are enough to stop the arrow;
      // an actual running response resets the count. Retain the page, and never send another refresh to find out.
      let lastRead = null, missed = 0, checking = false, wakePending = false, askedForPicture = false;
      const atDeadline = () => (lastRead === null ? statusUnavailable
        : lastRead === 'lost' ? connectionLost : 'Refresh running in the background. This page has not been updated.');
      const quiet = reason => {
        const changed = !active.quiet || lastRead !== reason;
        active.quiet = true;
        lastRead = reason;
        if (changed) showRefreshNotice(reason === 'lost' ? connectionLost : statusUnavailable);
      };
      const offline = active.offline = () => {
        if (!current()) return;
        quiet('lost');
        if (active.abortRead) active.abortRead();
        else later();
      };
      active.wake = () => {
        if (!active.quiet || !current()) return;
        if (checking) { wakePending = true; return; }
        clearTimeout(active.timer);
        active.timer = setTimeout(check, 0);
      };
      active.online = active.wake;
      globalThis.addEventListener?.('offline', offline);
      globalThis.addEventListener?.('online', active.online);
      const missing = reason => {
        if (++missed >= 2 || globalThis.navigator?.onLine === false) {
          quiet(globalThis.navigator?.onLine === false ? 'lost' : reason);
        } else lastRead = reason;
        later();
      };
      const later = () => {
        if (!current()) { finish(); return; }
        const remaining = deadline - Date.now();
        if (remaining <= 0) { finish(atDeadline(), active.quiet); return; }
        if (globalThis.navigator?.onLine === false) quiet('lost');
        clearTimeout(active.timer);
        active.timer = setTimeout(check, Math.min(active.quiet ? 8000 : delay, remaining));
        delay = Math.min(delay * 2, 4000);
      };
      async function check() {
        if (!current() || checking) return;
        const remaining = deadline - Date.now();
        if (remaining <= 0) { finish(atDeadline(), active.quiet); return; }
        if (globalThis.navigator?.onLine === false) { quiet('lost'); later(); return; }
        checking = true;
        const read = new AbortController();
        const abortRead = () => read.abort();
        controller.signal.addEventListener('abort', abortRead, { once: true });
        let readTimedOut = false, publishing = false, interrupted = false;
        active.abortRead = () => { interrupted = true; abortRead(); };
        const stalled = () => {
          // Retry a stalled read, but don't retry through a publication guard.
          if (publishing) { finish(statusUnavailable); return; }
          readTimedOut = true;
          abortRead();
        };
        let timeout = setTimeout(stalled, Math.min(8000, remaining));
        const retryTimedOutRead = () => {
          if (interrupted && Date.now() < deadline) { later(); return true; }
          if (!readTimedOut && Date.now() < deadline) return false;
          if (Date.now() >= deadline) { lastRead = null; finish(atDeadline(), true); }
          else missing(null);
          return true;
        };
        let installOutcome = null;
        // The cold shell takes the picture of a running answer (below), so it asks for one every other time. Any other page asks only to hear
        // when the refresh is over.
        const cold = DATA?.liveOverlay?.applied === false && DATA.liveOverlay.operatingPlan === 'unavailable';
        try {
          const response = await fetch('/data.json?refresh=status', {
            credentials: 'same-origin', cache: 'no-store', signal: read.signal,
            ...(cold && !askedForPicture ? {} : { headers: { 'X-Atlas-Follow': 'figures' } }),
          }).catch(error => {
            // Fetch reports a connection failure before headers as TypeError.
            // Abort and all response/body decisions have their own paths.
            if (!read.signal.aborted && current() && error?.name === 'TypeError') {
              missing('lost');
              return null;
            }
            throw error;
          });
          if (response === null || retryTimedOutRead()) return;
          if ((response.redirected || response.type === 'opaqueredirect') && current()) clearLastDisplay();
          if (response.status === 401 && current()) {
            clearLastDisplay();
            isolateShell();
            notice.className = 'note-box is-loading';
            notice.textContent = 'Sign in to view Budget.';
            finish();
            location.href = '/login';
            return;
          }
          const refreshState = response.headers?.get('X-Atlas-Refresh-State');
          const admitted = refreshState !== 'running'
            && response.headers?.get('X-Atlas-Observation-Qualified') === 'true'
            && response.headers?.get('X-Atlas-Refresh-Admission') === 'eligible-for-display';
          if (admitted) installOutcome = 'response-rejected';
          if (!current()) {
            if (admitted) installOutcome = 'superseded';
            return;
          }
          if (refreshState === 'running') {
            if (active.quiet) {
              active.quiet = false;
              delay = 500;
              showRefreshNotice('Refresh running in the background.', 'updating');
            }
            // #2242 option B: a page still showing the cold shell (no live data yet) takes the dated saved picture the server
            // has confirmed for this household while the refresh keeps running. Nothing else in a running answer is read.
            const showing = DATA?.liveOverlay;
            if (response.ok && showing?.applied === false && showing.operatingPlan === 'unavailable') {
              // A body that cannot be read changes nothing: the page keeps following the refresh.
              const data = await response.json().catch(() => null);
              if (retryTimedOutRead()) return;
              const retained = data?.liveOverlay?.retainedRefresh;
              if (current() && data?.liveOverlay?.applied === true && data.liveOverlay.operatingPlan !== 'unavailable'
                && typeof retained?.observedAt === 'string' && Number.isFinite(Date.parse(retained.observedAt))) {
                publishing = true;
                await SettlementSave.publishBackground(() => {
                  if (!current() || interrupted || Date.now() >= deadline) return;
                  DATA = previous = data;
                  const asof = $('asof');
                  if (asof) asof.textContent = formatSiteAsOfChip(DATA, PERIODS);
                  rerender();
                  showRefreshNotice('Updating. Showing the last complete refresh.', 'updating');
                });
              }
            }
            missed = 0; lastRead = 'running';
            askedForPicture = response.headers?.get('X-Atlas-Follow') !== 'held';
            if (!askedForPicture) delay = 250; // the server did the waiting
            later(); return;
          }
          const qualified = response.headers?.get('X-Atlas-Observation-Qualified');
          // Only the authenticated status route can deliver its existing
          // display-only result. It did not become a qualified refresh.
          const displayOnly = qualified === 'false' && refreshState === 'display-only';
          if (response.ok && qualified === 'false' && !displayOnly) {
            finish('Refresh withheld. This page has not been updated.');
            return;
          }
          if (response.ok && (qualified === 'true' || displayOnly)) {
            if (admitted) installOutcome = 'response-unreadable';
            let data = await response.json();
            if (retryTimedOutRead()) return;
            if (admitted) installOutcome = current() ? 'response-rejected' : 'superseded';
            // A weaker reading never replaces a complete one already on screen (s22 ruling 5). The display-only peer is
            // shown only where the page lacks a complete reading of the same household day; a different day installs it.
            if (current() && displayOnly && weaker(previous, data)) {
              finish('Refresh withheld. This page has not been updated.');
              return;
            }
            if (current() && data?.liveOverlay?.applied === true && (displayOnly || !data.liveOverlay.retainedRefresh
              && data.liveOverlay.currentPeriodActuals?.transactionCoverage === 'complete')) {
              if (!mayReplace(previous, data)) {
                periodsOwed = true;
                installOutcome = null;
                missed = 0; lastRead = 'running';
                delay = ASK_PERIODS_MS;
                later(); return;
              }
              const unchangedFrom = admitted ? response.headers.get('X-Atlas-Unchanged-From') : null;
              // A changed reading: Forecast is asked beside the page, which goes on scrolling and typing (answer-aside.js). The read itself
              // is over, so its limit does not count that time.
              const aside = typeof window !== 'undefined' ? window.AtlasAnswerAside : null;
              if (!unchangedFrom && aside) {
                clearTimeout(timeout);
                data = await aside(data, PERIODS, controller.signal);
                if (retryTimedOutRead()) return;
                timeout = setTimeout(stalled, Math.min(8000, deadline - Date.now()));
              }
              let installed = false, callbackEntered = false;
              publishing = true;
              await SettlementSave.publishBackground(() => {
                if (!current() || interrupted || Date.now() >= deadline) return;
                callbackEntered = true;
                periodsOwed = false;
                sayRefresh(null);
                DATA = data;
                const asof = $('asof');
                if (asof) asof.textContent = formatSiteAsOfChip(DATA, PERIODS);
                notice.remove();
                rerender(unchangedFrom);
                installed = true;
              });
              if (admitted) installOutcome = installed ? 'installed'
                : callbackEntered || current() ? 'not-installed' : 'superseded';
              const admission = response.headers?.get('X-Atlas-Refresh-Admission');
              if (active === follow && !controller.signal.aborted
                && ['rejected-before-display', 'held-by-display', 'eligible-for-display', 'not-observed'].includes(admission)) {
                try { console.debug('atlas-refresh-install', installed ? 'installed' : 'not-installed'); }
                catch (_) { /* Diagnostics only. */ }
              }
              if (installed && !displayOnly) completed?.();
              finish(installed ? undefined : statusUnavailable); // not installed: the arrow must not go on turning
              return;
            }
          }
          finish(statusUnavailable);
        } catch {
          if (!retryTimedOutRead()) finish(statusUnavailable);
        } finally {
          clearTimeout(timeout);
          controller.signal.removeEventListener('abort', abortRead);
          active.abortRead = null;
          checking = false;
          if (wakePending) { wakePending = false; active.wake(); }
          if (installOutcome !== null) {
            // Best effort, status only. This is not a publication acknowledgment
            // and never reaches the settlement or data routes.
            try {
              fetch('/client-timing', { method: 'POST', credentials: 'same-origin', cache: 'no-store', keepalive: true,
                headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshInstall: installOutcome }),
              }).catch(() => {});
            } catch (_) { /* The diagnostics path cannot affect the view. */ }
          }
        }
      }
      later();
    }
    refresh.moneyRefreshBusy = () => loading || !!follow || comingBack;
    refresh.addEventListener('click', () => load(true, refresh.moneyRefreshFinished));
    function load(forceRefresh = false, completed = null) {
      if (publicationFailed) { location.reload(); return; }
      if (loading) return;
      if (forceRefresh && follow?.quiet) { follow.wake(); return; }
      cancelFollow();
      loading = true;
      if (wrap && !notice.isConnected) wrap.prepend(notice);
      isolateShell();
      refresh.disabled = true;
      const controller = new AbortController();
      let publicationStarted = false, backgroundRefresh = false, ordinary = false, legacyCompleted = false;
      const attempt = { signal: controller.signal,
        current: () => activeLoad === attempt && !cancelled && DATA === null && !publicationStarted };
      activeLoad = attempt;
      let cancelled = false;
      const timer = setTimeout(() => controller.abort(), 180000);
      const disconnected = () => controller.abort();
      if (forceRefresh) globalThis.addEventListener?.('offline', disconnected);
      notice.className = 'note-box is-loading';
      notice.removeAttribute('data-said-above'); // a genuine boot or unresolved settlement still owns the surface
      if (forceRefresh) notice.setAttribute('data-force-refresh', '');
      else notice.removeAttribute('data-force-refresh');
      notice.textContent = forceRefresh
        ? 'Checking Lunch Money... This can take a couple of minutes. '
        : 'Loading current data... This can take a couple of minutes. ';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.textContent = 'Cancel';
      cancel.addEventListener('click', () => { cancelled = true; controller.abort(); });
      notice.append(cancel);
      // The treatment is rebuilt on every attempt because the
      // textContent reset above wipes the notice's children; success
      // removes it with the notice.
      notice.append(buildBootTreatment());
      decorateLastDisplay();
      if (!forceRefresh&&!DATA) askLastDisplay(controller.signal);
      // Timing only (public/client-timing.js): the first ordinary load's data fetch, then its first render.
      const timing = !forceRefresh && typeof window !== 'undefined' ? window.AtlasClientTiming : null;
      // The first ordinary load may use the request public/early-data.js started with the page (#2221). Only the ordinary
      // path with no pending settlement (initialData passes early: true) takes it; every other read, including the one
      // after a settlement outcome, is a fresh request, and an unused early request is cancelled.
      const wants = [SettlementSave.initialData(ordinaryRead => {
        ordinary = ordinaryRead?.early === true;
        // Only after the settlement reader has confirmed an ordinary read, let the already started Budget
        // stay navigable while this request waits, with dated figures or with none. This never installs or qualifies new data.
        if (forceRefresh && ordinaryRead?.early === true && DATA !== null
            && document.documentElement?.classList?.contains('stack-view')) {
          restoreShell();
          showRefreshNotice('Refreshing…', 'updating');
        }
        const early = typeof window !== 'undefined' ? window.AtlasEarlyData : null;
        const usable = !forceRefresh && ordinaryRead?.early === true && early && typeof early.take === 'function';
        if (!usable) early?.discard?.();
        const fresh = () => fetch(forceRefresh ? '/data.json?refresh=force' : '/data.json', { credentials: 'same-origin', signal: controller.signal });
        let response;
        if (usable) {
          timing?.fetchStart(early.startedAt);
          response = early.take(controller.signal).then(r => r || fresh());
        } else {
          timing?.fetchStart();
          response = fresh();
        }
        return response.then(async r => {
          if (r.redirected || r.type === 'opaqueredirect') clearLastDisplay();
          if (r.status === 401) { clearLastDisplay(); isolateShell(); location.href = '/login'; throw new Error('auth'); }
          if (!r.ok) throw new Error('data unavailable');
          backgroundRefresh = r.headers?.get('X-Atlas-Refresh-State') === 'running'
            || forceRefresh && r.status === 202;
          legacyCompleted = !backgroundRefresh && r.headers?.get('X-Atlas-Observation-Qualified') !== 'false'
            && r.headers?.get('X-Atlas-Refresh-State') !== 'display-only';
          const json = await r.json();
          timing?.fetchEnd();
          return json;
        });
      }, controller.signal, attempt)];
      wants.push(opts.periods
        ? fetch('/periods.json', { credentials: 'same-origin', signal: controller.signal })
          .then(async r => {
            if (!r.ok) return null;
            const json = await r.json();
            return json;
          })
          .catch(() => null)
        : Promise.resolve(null));
      wants.push(opts.history
        ? fetch('/balance-history.json', { credentials: 'same-origin', signal: controller.signal })
          .then(async r => {
            if (!r.ok) return null;
            const json = await r.json();
            return json;
          })
          .catch(() => null)
        : Promise.resolve(null));
      // Optional history cannot delay a usable dated Budget while its
      // provider check runs. Keep any feed already ready and attach late
      // successes to the same document without reacquiring financial data.
      // Periods is not optional in that sense: it is an input to the one
      // calculation the first render runs (Forecast.budgetRecommendInputs
      // via stack-shell), so publishing the older picture before it lands
      // runs that calculation twice on the same picture - once without
      // periods, once with - before the refresh has even finished.
      // Awaiting periods alone (history stays late) calculates the older
      // picture once, with the inputs its second render would have used.
      const optional = [null, null];
      const collect = Promise.all(wants.slice(1).map((promise, i) => promise.then(value => { optional[i] = value; })));
      let follows = null, initializing = false;
      wants[0].then(async d => {
        // Only a server-announced background check changes the boot order.
        // A complete data response still hands all inputs to the first render.
        if (!backgroundRefresh) await collect;
        // A second at most: a feed that hangs must not keep a usable Budget off the page.
        else await Promise.race([wants[1], new Promise(resolve => setTimeout(resolve, 1000))]);
        const [p, h] = optional;
        if (controller.signal.aborted) throw new Error('load cancelled');
        // An accepted check is not a completed observation. Keep the current
        // view visible; reloading immediately would only fetch the old picture.
        if (forceRefresh && backgroundRefresh && DATA !== null) {
          follows = DATA;
          restoreShell();
          showRefreshNotice('Refresh running in the background.', 'updating');
          return;
        }
        // Legacy completed responses still rebuild the once-wired views.
        if (forceRefresh && !backgroundRefresh) { if (legacyCompleted) completed?.(); location.reload(); return; }
        await SettlementSave.publishInitial(attempt, d, () => {
          publicationStarted = initializing = true;
          DATA = d; PERIODS = p || null; HISTORY = h || null;
          const asof = $('asof');
          if (asof) asof.textContent = formatSiteAsOfChip(d, PERIODS);
          for (const fn of onceHooks) fn(DATA, PERIODS, HISTORY);
          if (timing) timing.firstRender(rerender); else rerender();
        });
        await SettlementSave.initialized(attempt);
        if (backgroundRefresh) follows = d;
        if (backgroundRefresh) {
          // A late optional feed is not a fresh Budget observation.
          collect.then(() => {
            if (activeLoad !== attempt || !initializing || !DATA) return;
            if (PERIODS === optional[0] && HISTORY === optional[1]) return;
            const periodsChanged = PERIODS !== optional[0];
            [PERIODS, HISTORY] = optional;
            // History alone redraws nothing: the one registered render
            // (stack-shell render(d, periods)) takes no history, so a
            // history-only arrival would rerun the whole calculation on
            // identical inputs. HISTORY is stored above for App.history
            // readers; a periods change still redraws, as today.
            if (periodsChanged) rerender();
          });
        }
        refresh.disabled = false;
        restoreShell();
        if (backgroundRefresh) showRefreshNotice(d?.liveOverlay?.retainedRefresh
          ? 'Updating. Showing the last complete refresh.' : 'Updating. Current data is not available yet.', 'updating');
        else { notice.remove(); sayRefresh(null); }
      }).catch(err => {
        if (publicationStarted) publicationFailed = true;
        if (err.message === 'auth') return;
        // A fetch or its body that the connection cut off rejects as TypeError; a server that answered badly does not (#2517).
        const failed = err?.name === 'TypeError' || globalThis.navigator?.onLine === false ? 'Connection lost.' : 'Provider refresh failed.';
        // A manual refresh that brought nothing back takes nothing away: the figures already on the page stay, under the date they
        // already carry, beside a notice that says it failed. Never after a settlement outcome or a publication that had begun.
        if (forceRefresh && ordinary && DATA !== null && !publicationStarted) {
          controller.abort();
          restoreShell();
          showRefreshNotice((cancelled ? 'Refresh cancelled.' : failed) + ' This page has not been updated. ' + formatSiteAsOfChip(DATA, PERIODS) + '.', 'failed');
          return;
        }
        isolateShell();
        controller.abort();
        sayRefresh(null);
        notice.className = 'note-box crit';
        notice.removeAttribute('data-said-above');
        notice.textContent = publicationFailed
          ? 'Page initialization failed. Figures remain unavailable. Reload the page to continue. '
          : err.message === 'settlement-reconciliation'
          ? 'Assignment outcome needs reconciliation. Figures remain unavailable. '
          : cancelled
          ? 'Loading cancelled. Figures remain unavailable. '
          : forceRefresh ? failed + ' Figures remain unavailable. '
            : 'Current data could not be loaded. Figures remain unavailable. ';
        // The textContent reset wiped the loading copy of the
        // treatment; the terminated surface keeps the same branding
        // as a fresh, static copy — the mark's animation is keyed to
        // .is-loading and disabled under .crit, so nothing moves and
        // nothing announces loading (the span stays aria-hidden
        // decoration; the crit text above remains the message).
        notice.append(buildBootTreatment());
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = publicationFailed ? 'Reload page' : 'Retry';
        retry.addEventListener('click', () => publicationFailed ? location.reload() : load(forceRefresh));
        notice.append(retry);
      }).finally(() => {
        loading = false;
        refresh.disabled = publicationFailed;
        clearTimeout(timer);
        if (forceRefresh) globalThis.removeEventListener?.('offline', disconnected);
        if (follows && !publicationFailed && DATA === follows) followRefresh(follows, undefined, completed);
        else awaitPeriods();
      });
    }
    load();
    watchBudgetRelease();
    watchHouseholdDay(() => extendableCurrentDay(DATA, typeof Forecast !== 'undefined' ? Forecast : null), () => { void comeBack(); });
  }

  return {
    register: fn => hooks.push(fn),
    once: fn => onceHooks.push(fn),
    rerender,
    boot,
    get data() { return DATA; },
    get periods() { return PERIODS; },
    get history() { return HISTORY; },
  };
})();
