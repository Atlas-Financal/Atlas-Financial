'use strict';
// #1712 (Budget page truth audit, part 4 item 10): the Bills account card on the default Budget page printed the
// word "now" after its balance whatever the reading's age. The two dates beside it were right; the word was not.
//
// OD-068 (Dale, 2026-11-28; #821 7244263113): a coherent bank sync dated today or the previous household day is
// current. So "now" stays for those two, and only those two. Anything older is served as the dated, retained view
// (liveOverlay.retainedRefresh, the signal that already turns the current-period chip from "Now" to "As of"), and
// there the card prints the figure and the bank reading's own date with no "now". No word, label or banner is added.
//
// Path: invented provider evidence -> the real server entry (Live.applyForServer) -> the served document -> the real
// Stack page scripts (test/lib/budget-page-harness.js) -> the Bills account card head. When Playwright is present
// (local runs), the same served documents are also opened as the real default page in Chromium at 1440 and 390 wide.
// A source mutant (the word printed on every reading, as on main before this change) must be caught.
//
// Invented household only (test/fixtures/budget-surface-data.js). No data.json, credential, provider write or network.
// `node test/test-bills-card-dated-word.js`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const Fixture = require('./fixtures/budget-surface-data');

// The repository identity file carries household payee patterns. The live path reads it by path; substitute
// invented rules in memory only (nothing is written), as test/test-previous-day-cash-current.js does.
const IDENTITY = path.join(root, 'docs', 'connectivity', 'transaction-identity.json');
const realRead = fs.readFileSync;
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Synthetic payroll', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'mortgage', payeePattern: 'Synthetic mortgage', atlasAccountId: 'chequing-a', direction: 'debit' },
] };
fs.readFileSync = function(file, ...args) {
  if (typeof file === 'string' && path.resolve(file) === IDENTITY) return JSON.stringify(identity);
  return realRead.call(this, file, ...args);
};
const Live = require('../scripts/live-plan');
const Memory = require('../scripts/server-observation-memory');
const { loadStackPage } = require('./lib/budget-page-harness');

let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };
const quiet = async fn => { const e = console.error, l = console.log; console.error = console.log = () => {};
  try { return await fn(); } finally { console.error = e; console.log = l; } };

const env = { ATLAS_LIVE_OVERLAY: 'live', LUNCHMONEY_ACCESS_TOKEN: 'SYNTHETIC-CREDENTIAL-CANARY',
  ATLAS_LUNCHMONEY_API_BASE: 'http://127.0.0.1:9/v2',
  ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify({ ...Fixture.map, scope: 'live' }) };
const REQUEST = '2026-08-20T18:00:00.000Z'; // Aug 20, 11:00 a.m. Pacific
// Every required balance synced at 10:55 a.m. Pacific on the given household day (one coherent cohort).
const at = day => day + 'T17:55:00.000Z';
function payload(sync) {
  const p = { ...Fixture.payload(), tags: [], fetchedAt: REQUEST };
  p.accounts = p.accounts.map(a => ({ ...a, balance_last_update: sync, updated_at: sync }));
  return p;
}
async function serve(sync) {
  let check = null;
  const data = await quiet(() => Live.applyForServer(Fixture.canonical(), env, {
    evidence: { schema: Memory.SCHEMA, payload: payload(sync) }, onObservation: value => { check = value; } }));
  return { data, qualified: !!(check && check.qualified === true) };
}
const text = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
function billsHeadOf(html) {
  const i = html.indexOf('data-stack-card="billsacct"');
  if (i < 0) return null;
  const card = html.slice(html.lastIndexOf('<details', i), html.indexOf('</details>', i));
  return text(card.slice(card.indexOf('<summary'), card.indexOf('</summary>')));
}
async function stackHead(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered', 'the Stack page renders the served document');
  return billsHeadOf(page.blockHtml('cards'));
}

(async () => {
  console.log('1. Served path: the word follows OD-068, the dates stay as they are');
  // Bills (chequing-a) reads 1,215 in the invented payload; the date beside it is the bank's own day.
  const cases = [
    ['a sync dated today', '2026-08-20', true, 'Bills account Bank reading Aug 20 $1,215 now'],
    ['a sync dated the previous household day (OD-068: current)', '2026-08-19', true, 'Bills account Bank reading Aug 19 $1,215 now'],
    ['a sync two days old (the bank missed a full day)', '2026-08-18', false, 'Bills account Bank reading Aug 18 $1,215'],
    ['a sync three days old', '2026-08-17', false, 'Bills account Bank reading Aug 17 $1,215'],
  ];
  const served = {};
  for (const [label, day, current, head] of cases) {
    const r = await serve(at(day));
    served[day] = r.data;
    eq([r.qualified, !!r.data.liveOverlay.retainedRefresh], [current, !current],
      label + ': ' + (current ? 'a current check, not a dated view' : 'refused, served as the dated view'));
    eq(await stackHead(r.data), head, label + ': the Bills account card reads "' + head + '"');
  }

  console.log('1b. #1797: the word must agree with the page data time (the oldest relied-on sync)');
  {
    // Cash cohort read today (one coherent reading, qualified), but a relied-on card last synced
    // yesterday, so the page's "Last updated" time is yesterday. The Bills reading is today's, yet
    // "now" beside yesterday's page time would claim more than the page itself shows: the figure
    // and its own reading date stand alone. No word is added.
    const p = payload(at('2026-08-20'));
    for (const a of p.accounts) a.plaid_last_successful_update = at('2026-08-20');
    const card = p.accounts.find(a => a.id === 2001);
    card.plaid_last_successful_update = at('2026-08-19');
    let check = null;
    const data = await quiet(() => Live.applyForServer(Fixture.canonical(), env, {
      evidence: { schema: Memory.SCHEMA, payload: p }, onObservation: value => { check = value; } }));
    eq(!!(check && check.qualified === true), true, '#1797: the cash cohort read today still qualifies');
    eq(data.liveOverlay.currentPeriodActuals.lastSuccessfulSyncAt, at('2026-08-19'),
      '#1797: the page data time is the oldest relied-on sync (the card, yesterday)');
    eq(await stackHead(data), 'Bills account Bank reading Aug 20 $1,215',
      '#1797: no "now" when the page data time is a different day than the Bills reading');
  }

  console.log('2. A mutant that prints the word on every reading (main before #1712) is caught');
  {
    const src = realRead.call(fs, path.join(root, 'public', 'stack-cards.js'), 'utf8');
    const fixed = 'now == null || dated ? null : \'\'';
    assert.equal(src.split(fixed).length, 2, 'the guarded line is present once');
    const mutant = src.replace(fixed, 'now == null ? null : \'\'');
    // The real shell and cards, in one vm, over the served documents above.
    const box = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, Date, console };
    vm.runInNewContext(realRead.call(fs, path.join(root, 'public', 'stack-shell.js'), 'utf8'), box);
    const shell = box.window.StackBlocks;
    const STACK = { register: () => {}, isEstimated: shell.isEstimated, estClass: shell.estClass, budgetTrust: shell.budgetTrust,
      barWidth: shell.barWidth, money: shell.money, billName: shell.billName };
    const load = source => { const b = { module: { exports: {} }, window: { StackBlocks: STACK }, StackBlocks: STACK, Intl, Date };
      vm.runInNewContext(source, b); return b.module.exports; };
    const F = require('../public/forecast');
    const headWith = (cards, data) => {
      const opts = F.budgetRecommendInputs(data, { periods: [], settlementEvidence: null });
      const rec = F.recommend(data.plan, data.meta.asOf, opts);
      const v = rec.payPeriodViews.find(x => x.role === 'active');
      return billsHeadOf(cards.buildCardsHTML({ data, plan: data.plan, recommendation: rec, selectedPeriodKey: v.start }));
    };
    eq([headWith(load(src), served['2026-08-18']), headWith(load(src), served['2026-08-19'])],
      ['Bills account Bank reading Aug 18 $1,215', 'Bills account Bank reading Aug 19 $1,215 now'],
      'control: the real cards in the vm agree with the served page');
    eq(headWith(load(mutant), served['2026-08-18']), 'Bills account Bank reading Aug 18 $1,215 now',
      'the mutant prints "now" on the two-day-old reading, so section 1 fails on it');
  }

  console.log('3. The real default page in Chromium, desktop and phone width (local; skipped without Playwright)');
  let chromium = null;
  try { require.resolve('playwright'); ({ chromium } = require('playwright')); } catch (_) { chromium = null; }
  if (!chromium) console.log('  SKIP  Playwright not installed (the hosted npm test runner); sections 1 and 2 still ran');
  else {
    const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2' };
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    try {
      for (const [, day, , head] of cases) for (const width of [1440, 390]) {
        const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce', colorScheme: 'light' });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', route => {
          const u = new URL(route.request().url());
          if (route.request().method() !== 'GET' || u.origin !== 'http://bills-word.test') return route.abort();
          if (u.pathname === '/data.json') return route.fulfill({ json: served[day] });
          if (['/periods.json', '/balance-history.json', '/running-build.json'].includes(u.pathname)) return route.fulfill({ json: null });
          const file = path.join(root, 'public', u.pathname === '/' ? 'index.html' : u.pathname.slice(1));
          if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
          return route.fulfill({ body: realRead.call(fs, file), contentType: TYPES[path.extname(file)] || 'application/octet-stream' });
        });
        await page.goto('http://bills-word.test/');
        await page.waitForSelector('[data-stack-card="billsacct"] summary', { timeout: 30000 });
        const shown = await page.evaluate(() => document.querySelector('[data-stack-card="billsacct"] summary').innerText.replace(/\s+/g, ' ').trim());
        eq([shown, errors], [head, []], day + ' at ' + width + ' wide: the default page shows "' + head + '"');
        await page.close();
      }
    } finally { await browser.close(); }
  }
  console.log('PASS Bills account card word (#1712): ' + checks + ' checks; "now" only on a reading OD-068 calls current');
})().catch(error => { console.error(error); process.exitCode = 1; });
