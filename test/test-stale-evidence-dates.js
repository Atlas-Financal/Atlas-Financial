'use strict';
// A1 (owner-approved audit, 1.0): stale evidence must never read as "Now" or "today".
// The CI half of test/browser-stale-evidence-never-now.js, invented data only: (ii) a page
// open past the household day (America/Vancouver) marks itself dated, the same day does
// not, and nothing reloads or fetches by itself; (iii-b) with no plan opening date, a
// mismatched observation never lends its date to the old Bills balance. The old Budget
// page's dated-view marker, live-dot stylesheet rules and
// Latest recorded Bills balance line retired with that page. Expected values are the
// fixture's own literals.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../public/forecast');
const fx = require('./fixtures/budget-surface-data');

const ROOT = path.join(__dirname, '..');
let failures = 0;
function ok(cond, msg, detail) {
  console.log(`${cond ? '  PASS' : '  FAIL'}  ${msg}${!cond && detail ? `  — ${detail}` : ''}`);
  if (!cond) failures++;
}

console.log('\n=== (ii) a page open past the household day marks itself dated; it never reloads or fetches by itself ===');
{
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const start = app.indexOf('function householdDayNow()');
  const end = app.indexOf('/* ------------------------------------------------------------------ boot */');
  assert.ok(start > 0 && end > start, 'the day watcher is present in app.js');
  let now = Date.parse('2026-08-20T20:00:00Z'); // 13:00 on Aug 20 in Vancouver (UTC-7)
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  // A tiny document: enough DOM for the chip, the notice and its button.
  function world() {
    const listeners = [], intervals = [], inserted = [], attrs = {};
    let reloads = 0, fetches = 0, confirms = 0, answer = true, visibility = 'visible';
    const chip = { textContent: 'Now', attrs: {}, hasAttribute(n) { return n in this.attrs; }, setAttribute(n, v) { this.attrs[n] = v; } };
    const el = tag => ({ tag, children: [], attrs: {}, className: '', textContent: '', listeners: {},
      setAttribute(n, v) { this.attrs[n] = v; }, append(...n) { this.children.push(...n); },
      addEventListener(n, fn) { this.listeners[n] = fn; } });
    const document = {
      documentElement: { setAttribute(n, v) { attrs[n] = v; }, getAttribute: n => attrs[n] || '' },
      body: { firstChild: null, insertBefore(node) { inserted.push(node); } },
      createElement: el, createTextNode: text => ({ text }),
      querySelector: sel => sel === '.blend-now' ? chip : sel === '[data-page-day-notice]' ? inserted[0] || null : null,
      addEventListener: (n, fn) => listeners.push([n, fn]), get visibilityState() { return visibility; } };
    const ctx = vm.createContext({ Intl, Date: FakeDate, setInterval: fn => { intervals.push(fn); }, addEventListener: (n, fn) => listeners.push([n, fn]),
      fetch() { fetches++; return Promise.reject(new Error('no request expected')); }, XMLHttpRequest: function () { fetches++; },
      confirm() { confirms++; return answer; }, document, location: { reload() { reloads++; } } });
    vm.runInContext(app.slice(start, end) + '\nwatchHouseholdDay();', ctx);
    return { listeners, intervals, inserted, attrs, chip, counts: () => ({ reloads, fetches, confirms }), setVisible: v => { visibility = v; }, setConfirm: v => { answer = v; } };
  }
  const w = world();
  const tick = () => w.intervals.forEach(fn => fn());
  tick();
  ok(w.inserted.length === 0 && !w.attrs['data-page-day-passed'], 'same household day: nothing is marked');
  now = Date.parse('2026-08-21T06:30:00Z'); // 23:30 Aug 20 in Vancouver: still the same household day
  tick();
  ok(w.inserted.length === 0, 'UTC midnight is not the household day: nothing at 23:30 Vancouver');
  // The tab is HIDDEN when the household day changes (nobody is there): no request, no reload, and
  // nothing visible is needed yet.
  w.setVisible('hidden');
  now = Date.parse('2026-08-21T07:05:00Z'); // 00:05 on Aug 21 in Vancouver
  tick();
  ok(w.counts().reloads === 0 && w.counts().fetches === 0, 'a hidden tab across the household day makes no request and does not reload', JSON.stringify(w.counts()));
  ok(w.attrs['data-page-day-passed'] === '2026-08-20', 'the page marks itself as from the day it loaded', String(w.attrs['data-page-day-passed']));
  ok(w.chip.textContent === 'As of Aug 20' && w.chip.attrs['data-blend-now-dated'] === '2026-08-20', 'the chip reads As of Aug 20, not Now', w.chip.textContent);
  const notice = w.inserted[0];
  const text = node => node.text !== undefined ? node.text : [node.textContent || '', ...(node.children || []).map(text)].join('');
  ok(notice && /^This page is from Aug 20\. Reload for today$/.test(text(notice)) && notice.attrs['data-page-day-notice'] === '2026-08-20',
    'a visible notice says This page is from Aug 20 and offers Reload for today', notice ? text(notice) : 'none');
  // Coming back to the tab shows it (already shown) and still reloads nothing.
  w.setVisible('visible');
  w.listeners.filter(([n]) => n === 'visibilitychange').forEach(([, fn]) => fn());
  tick(); tick();
  ok(w.inserted.length === 1 && w.counts().reloads === 0 && w.counts().fetches === 0,
    'returning to the tab, and every later tick, add no second notice, no reload and no request', JSON.stringify(w.counts()));
  // Only a click reloads.
  const button = notice.children.find(child => child.tag === 'button');
  ok(button && button.attrs['data-page-day-reload'] === '' && typeof button.listeners.click === 'function', 'the notice carries a Reload button');
  // The same confirmation as the "Reload Atlas" update notice: Cancel reloads nothing, OK reloads once.
  w.setConfirm(false); button.listeners.click();
  ok(w.counts().reloads === 0 && w.counts().confirms === 1, 'Cancel in the confirmation reloads nothing', JSON.stringify(w.counts()));
  w.setConfirm(true); button.listeners.click();
  ok(w.counts().reloads === 1, 'a click on Reload for today, confirmed, reloads once', String(w.counts().reloads));
  // A tab resumed on the next day, with no timer ever having fired, shows the notice and does not reload.
  now = Date.parse('2026-08-20T20:00:00Z');
  const w2 = world();
  now = Date.parse('2026-08-21T15:00:00Z');
  w2.listeners.filter(([n]) => n === 'visibilitychange').forEach(([, fn]) => fn());
  ok(w2.inserted.length === 1 && w2.counts().reloads === 0 && w2.counts().fetches === 0,
    'resuming the tab on the next household day shows the notice and does not reload', JSON.stringify(w2.counts()));
  // A chip that already reads a dated As of keeps its older evidence day.
  now = Date.parse('2026-08-20T20:00:00Z');
  const w3 = world();
  w3.chip.textContent = 'As of Aug 17'; w3.chip.attrs['data-blend-now-dated'] = '2026-08-17';
  now = Date.parse('2026-08-21T15:00:00Z');
  w3.listeners.filter(([n]) => n === 'visibilitychange').forEach(([, fn]) => fn());
  ok(w3.chip.textContent === 'As of Aug 17', 'a dated chip keeps its older evidence day', w3.chip.textContent);
  ok(!/location\.reload\(\)\s*;?\s*}\s*;?\s*\n\s*if \(typeof document/.test(app) && !/const check = \(\) => \{[^}]*location\.reload/.test(app),
    'the timer and visibility handlers never call location.reload');
}

console.log('\n=== (iii-b) with no plan opening date, a mismatched observation never lends its date ===');
{
  // The plan's Bills value is 15.00 with no opening date; a different observation (20.00) is dated Aug 20.
  // The old value never borrows that date: its date is unavailable, and so is the balance it would carry.
  const data = fx.canonical();
  delete data.plan.opening;
  const bills = data.plan.startingCash.breakdown.find(row => row.id === 'chequing-a');
  const out = F.billsAccountPeriodBalance(data.plan, '2026-08-20',
    { observedCash: { accounts: [{ accountId: 'chequing-a', value: bills.value + 5, evidenceDate: '2026-08-20' }] } });
  ok(out.status === 'unavailable' && out.observedAsOf == null, 'the old balance carries no date at all (never August 20)', String(out.observedAsOf));
  ok((out.issues || []).some(row => row.code === 'bills-cash-unavailable') && (out.issues || []).some(row => row.code === 'cash-observation-misaligned'),
    'it says why: a dated posted Bills balance is unavailable and the observation does not match');
  // Control: with the opening date present, the old value is dated by its own row.
  const withOpening = fx.canonical();
  const dated = F.billsAccountPeriodBalance(withOpening.plan, '2026-08-20',
    { observedCash: { accounts: [{ accountId: 'chequing-a', value: withOpening.plan.startingCash.breakdown.find(row => row.id === 'chequing-a').value + 5, evidenceDate: '2026-08-20' }] } });
  ok(dated.observedAsOf === withOpening.plan.opening.asOf && dated.observedAsOf !== '2026-08-20', 'control: with an opening date it is that date, still never August 20', String(dated.observedAsOf));
}

// The Stack page dates a retained Budget by its last successful sync (the quiet "as of" line).
(async () => {
  const { loadStackPage } = require('./lib/budget-page-harness');
  const stale = JSON.parse(JSON.stringify(fx.served()));
  stale.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt = '2026-08-17T17:55:00.000Z';
  stale.liveOverlay.retainedRefresh = { source: 'provider', qualified: false, observedAt: '2026-08-17T17:55:00.000Z',
    checkedAt: '2026-08-20T18:00:00.000Z', reason: 'stale-live-cash-evidence' };
  const stack = await loadStackPage({ data: stale });
  ok(stack.status() === 'rendered', 'the Stack renders a retained Budget');
  const header = stack.document.getElementById('stack-root').querySelector('[data-stack-updated]');
  ok(/^as of Aug 17,/.test(header.textContent), 'Stack dates a retained Budget by its last successful sync', header.textContent);
  if (failures) { console.log(`\n${failures} CHECK(S) FAILED`); process.exit(1); }
  console.log('\nALL CHECKS PASSED');
})().catch(error => { console.error(error); process.exit(1); });
