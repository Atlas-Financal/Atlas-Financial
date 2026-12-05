'use strict';
// #1914: no trust/estimate wording on the page. A bill whose published label
// carries the qualifier "(estimated timing)" must print without it — in the
// glance bill line and in the bill detail evidence heading — while the figure
// keeps its date and the dash. Hidden rendered attributes and assistive
// labels must not carry "estimated" either. Internal machine trust attributes
// (data-trust="estimated") are data the page never renders as text; they are
// out of #1914 scope and must stay. Invented data only.
// `node test/test-bill-estimated-timing.js`
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const { CORE_ENGINE_PATHS } = require('./lib/engine-scripts');

const ROOT = path.join(__dirname, '..');
let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };

const mk = id => {
  const el = { id, textContent: '', style: {}, attributes: {}, children: [], addEventListener() {}, setAttribute() {},
    removeAttribute() {}, appendChild(c) { return c; }, append() {}, remove() {}, insertAdjacentHTML() {}, querySelectorAll: () => [] };
  let h = ''; Object.defineProperty(el, 'innerHTML', { get: () => h, set(v) { h = String(v); } });
  return el;
};
const sb = {
  document: { getElementById: mk, createElement: () => mk('c'), createElementNS: () => mk('s'), querySelector: () => null,
    querySelectorAll: () => [], documentElement: mk('html'), body: { scrollHeight: 0 } },
  localStorage: { getItem: () => null, setItem() {} }, addEventListener() {}, matchMedia: () => ({ addEventListener() {} }),
  getComputedStyle: () => ({ getPropertyValue: () => '' }), requestAnimationFrame() {}, innerWidth: 1200, innerHeight: 800, scrollY: 0,
  console: { log() {}, warn() {}, error() {}, info() {} }, fetch: () => new Promise(() => {}),
};
sb.window = sb; sb.globalThis = sb; Object.assign(sb, { AbortController, setTimeout, clearTimeout });
vm.createContext(sb);
for (const f of ['public/app.js', ...CORE_ENGINE_PATHS, 'public/stack-boot.js']) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), sb, { filename: f });
  if (f === 'public/app.js') vm.runInContext('App.boot=()=>{};', sb);
}
const page = name => vm.runInContext(name, sb);
const Detail = require('../public/bill-detail');
const { loadHeldStackPage } = require('./lib/budget-page-harness');
const { START, END, NEXT, input } = require('./fixtures/private-period-history-input');
const test = require('node:test');

// The rendered page as a person or screen reader meets it: visible and
// hidden text plus readable attributes/labels. Machine-only trust
// attributes (data-bad-term-trust and friends) never render as text.
const renderedCopy = html => [
  String(html || '').replace(/<[^>]+>/g, ' '),
  ...Array.from(String(html || '').matchAll(/\b(?:title|aria-label|aria-description|aria-valuetext|alt|placeholder)=(?:\"([^\"]*)\"|'([^']*)')/gi),
    m => m[1] ?? m[2]),
].join(' ');
const noEstimated = (html, msg) => check(!/\bestimated\b/i.test(renderedCopy(html)), msg);

test('the saved bill keeps its date and drops the timing qualifier', async () => {
  const data = input({ day: NEXT }).data;
  const row = { id: 'invented-space', label: 'Invented rehearsal space ( estimated timing )', date: START,
    status: 'planned', planned: 80, confidence: 'confirmed' };
  const archive = { schema: 'atlas-private-period-history-projection/v1', capturedAt: NEXT + 'T18:00:00Z',
    content: { kind: 'closing', closingState: 'complete-at-capture', asOf: END,
      period: { start: START, end: END, timezone: 'America/Vancouver' },
      publication: { incomeTotal: 100, incomeTrust: 'calculated', budgetHold: 0, balanceAfterDeductions: 20,
        periodBillLoad: 80, periodBillLoadTrust: 'calculated', bills: [row] },
    },
  };
  const page = await loadHeldStackPage(data, [archive]);
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), START);
  const html = page.blockHtml('waterfall');
  assert.match(html, /Invented rehearsal space[^<]*Feb 1/);
  noEstimated(html, 'the saved bill line avoids estimate wording in text and accessible labels');
});

console.log('2. The bill detail evidence heading drops it too');
{
  const row = { id: 'invented-space', label: 'Invented rehearsal space (estimated timing)',
    date: '2026-11-01', status: 'planned', settlement: 'unverified', planned: 80, actual: 0, remaining: 80 };
  const html = Detail.html(row, {}, { label: 'Invented rehearsal space', amount: '$80.00', status: 'planned' });
  check(!/estimated timing/i.test(html), 'the detail carries no "estimated timing"');
  check(html.includes('Invented rehearsal space'), 'the bill name still prints');
  noEstimated(html, 'the bill detail carries no "estimated" in text or readable attributes');
  const bare = Detail.html(row, {}, {});
  check(!/estimated timing/i.test(bare) && bare.includes('Invented rehearsal space'), 'without a supplied summary the heading still drops the qualifier');
}

console.log('3. Hidden rendered estimate tags are gone');
{
  const coverage = { trust: 'estimated', toConfirm: [{ question: 'To confirm: which card did this pay?',
    date: '2026-09-20', amount: 105, fromAccount: 'chequing-a' }] };
  const html = Detail.visaPaymentsHtml([], coverage);
  check(html.includes('data-card-payment-to-confirm'), 'the To-confirm block still prints');
  check(/data-card-payment-to-confirm data-trust="estimated"/.test(html), 'the block retains its internal machine trust');
  noEstimated(html, 'the To-confirm block carries no "estimated"');
  const tag = page('cardEstimateAsOfHtml')({ applied: true, operatingPlan: 'live', observedAsOf: '2026-09-20',
    observedCash: { accounts: [{ evidenceDate: '2026-09-20', observedAsOf: '2026-09-20' }] } });
  check(tag && tag.includes('as of September 20'), 'the dated observation still prints: ' + tag);
  check(tag && /data-trust="estimated"/.test(tag), 'the as-of tag retains its internal machine trust');
  noEstimated(tag, 'the as-of tag carries no "estimated"');
}

console.log(`\nAll bill estimated-timing checks passed (${checks}).`);
