'use strict';
/* The assistant packet answers the Stack page's question (finish-line audit
 * finding 12, #821 6788704527).
 * `node test/test-assistant-packet-equals-page.js`
 *
 * Other AI tools read /assistant/current and /assistant/mcp and then advise
 * the household, so for the same served data the packet must print the
 * page's own figures and tags. Before this change the packet called Forecast
 * with different inputs (no worksheet knobs, no extraDebtTarget, no observed
 * cash or period history, overdraft facilities under a key the engine does not
 * read, and the raw rather than the PA-5 effective operating verdict), tagged
 * any non-null figure "calculated", and after a refresh rejected before any
 * household date was observed it published the committed opening as status
 * ok while the page said unavailable.
 *
 * Each case boots the Stack page on the served document against a stub DOM
 * and builds the real packet on the same document, spying on Forecast in
 * both. Nothing rendered or computed is printed: mismatches are reported by
 * key name only.
 *
 * The page compared is the Stack page (public/stack-shell.js): the shell's
 * Forecast.recommend call, which it hands to its blocks as
 * StackBlocks.context().recommendation. The old Budget page's own comparison
 * and its budgetBreakdown parity were retired with that page
 * (docs/C1_TEST_DISPOSITIONS.md).
 * The printed Stack surplus is compared with the packet in test-packet-pay-period-total-terms.js.
 */
const { CORE_ENGINE_PATHS } = require('./lib/engine-scripts');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const heldBillsOnly = process.argv.includes('--held-stack-bills');
const periods = heldBillsOnly ? null : JSON.parse(read('public/periods.json'));

let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};
const SPIED = ['recommend', 'budgetBreakdown'];

function bootPage(data, servedPeriods = periods) {
  const els = new Map();
  const mk = id => {
    const el = { id, textContent: '', value: '', children: [], style: {}, attributes: {}, hidden: false, checked: false,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, setAttribute(k, v) { this.attributes[k] = v; }, removeAttribute() {},
      appendChild(c) { return c; }, append() {}, remove() {}, insertAdjacentHTML() {}, querySelector: () => mk('q'), querySelectorAll: () => [], getBoundingClientRect: () => ({ left: 0, width: 0, top: 0, height: 0 }), scrollTo() {}, dataset: {}, scrollLeft: 0, clientWidth: 0, scrollWidth: 0 };
    let h = ''; Object.defineProperty(el, 'innerHTML', { get: () => h, set(v) { h = String(v); } });
    return el;
  };
  const get = id => { if (!els.has(id)) els.set(id, mk(id)); return els.get(id); };
  const calls = {};
  const errors = [];
  const sb = {
    document: { getElementById: get, createElement: () => mk('c'), createElementNS: () => mk('s'),
      querySelector: () => null, querySelectorAll: () => [], documentElement: mk('html'), body: { scrollHeight: 0 },
      head: { appendChild: c => c } },
    location: { pathname: '/', search: '', hash: '', href: 'http://page.invalid/' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {}, matchMedia: () => ({ addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '' }), requestAnimationFrame() {},
    innerWidth: 1200, innerHeight: 800, scrollY: 0,
    console: { log() {}, warn() {}, error: (...a) => errors.push(a), info() {} },
    fetch: url => Promise.resolve({ status: 200, ok: true, json: () => (String(url).includes('periods') ? servedPeriods
      : String(url).includes('balance-history') ? null : data) }),
  };
  sb.window = sb; sb.globalThis = sb;
  Object.assign(sb, { AbortController, URLSearchParams, setTimeout, clearTimeout });
  vm.createContext(sb);
  for (const f of ['public/app.js', 'public/display-name.js', ...CORE_ENGINE_PATHS]) vm.runInContext(read(f), sb, { filename: f });
  for (const fn of SPIED) {
    const orig = sb.Forecast[fn];
    // origin: which script asked, read from the caller's file (the Stack shell or another script).
    sb.Forecast[fn] = function (...args) {
      const r = orig.apply(this, args);
      (calls[fn] = calls[fn] || []).push({ args, r, origin: /stack-shell\.js/.test(new Error().stack) ? 'shell' : 'other' });
      return r;
    };
  }
  for (const f of ['public/stack-boot.js', 'public/stack-shell.js']) vm.runInContext(read(f), sb, { filename: f });
  return new Promise(resolve => setTimeout(() => resolve({ calls, sb, errors }), 60));
}

function buildPacket(data, servedPeriods = periods) {
  // A fresh module graph per case so the spy wraps the Forecast the packet uses.
  for (const k of Object.keys(require.cache)) {
    if (k.startsWith(path.join(ROOT, 'public')) || k.startsWith(path.join(ROOT, 'scripts'))) delete require.cache[k];
  }
  const F = require('../public/forecast.js');
  const calls = {};
  for (const fn of SPIED) {
    const orig = F[fn];
    F[fn] = function (...args) { const r = orig.apply(this, args); (calls[fn] = calls[fn] || []).push({ args, r }); return r; };
  }
  const A = require('../scripts/assistant-packet.js');
  const packet = A.buildPacket({ data: JSON.parse(JSON.stringify(data)), periods: servedPeriods, questionsMarkdown: '', env: {}, now: '2026-11-11T00:00:00Z' });
  return { calls, packet };
}

// Structural equality by key; reports differing key names, never values.
const canon = v => JSON.stringify(v === undefined ? '__undefined__' : v);
function diffKeys(a, b) {
  const keys = [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].sort();
  return keys.filter(k => canon(a && a[k]) !== canon(b && b[k]));
}
const cents = n => (n == null || !Number.isFinite(Number(n)) ? null : Math.round(Number(n) * 100));
const activePeriod = advice => ((advice && advice.defaultView && advice.defaultView.calendarPeriods) || [])
  .find(p => p && p.id === 'this-pay-period') || null;

// Owner stop 2: no packet tag may be more certain on this change than on its
// base. CEILING is, per packet path, the most certain tag the base code
// (b32c2df) can print there, read from that code rather than from any one
// document: trustFor printed "calculated" for any non-null figure; Balance
// After Deductions carries Forecast's own calculated/estimated; the
// facility rows print calculated or unknown; the trajectory passes Forecast's
// normalSpending tag through (unavailable, estimated or calculated). A path
// the base never tagged may print at most "estimated". Any tag outside the
// known vocabulary ranks most certain, so it fails closed.
const RANK = { unknown: 0, unavailable: 0, estimated: 1, planned: 1, 'planned-unconfirmed': 1, calculated: 2 };
const rank = t => (Object.prototype.hasOwnProperty.call(RANK, t) ? RANK[t] : 3);
const CEILING = {
  'current.spendableHouseholdCash': 'calculated',
  'forecast.recommendation': 'calculated',
  'forecast.predictedEndingBalance': 'calculated',
  'current.debts.facilities[]': 'calculated',
};
function packetTags(packet) {
  const out = [];
  (function walk(v, p) {
    if (Array.isArray(v)) { v.forEach(x => walk(x, p + '[]')); return; }
    if (!v || typeof v !== 'object') return;
    for (const k of Object.keys(v)) {
      if (k === 'trust' && typeof v[k] === 'string') out.push([p, v[k]]);
      else walk(v[k], p ? p + '.' + k : k);
    }
  })(packet, '');
  return out;
}
function noTagMoreCertainThanBase(packet, what) {
  const tags = packetTags(packet);
  const over = tags.filter(([p, t]) => rank(t) > rank(CEILING[p] || 'estimated'));
  ok(tags.length > 0 && over.length === 0,
    'no packet tag is more certain than its base allows — ' + what,
    over.map(([p, t]) => p + '=' + t).join(', '));
}

function invented(extra) {
  const d = require('./fixtures/savings-daily-consumer-data')();
  d.paypal = { perMonth: 37 };
  d.periodHistory = [];
  return Object.assign(d, extra || {});
}

async function checkUnavailableStackCategories() {
  const assert = require('node:assert/strict');
  const { loadStackPage } = require('./lib/budget-page-harness');
  const { buildPacket } = require('../scripts/assistant-packet');
  const { invented, data, periods } = require('./fixtures/figures-inputs/card-hold-release.json');
  assert.equal(invented, true);
  const packetFor = (served, history = periods) => buildPacket({
    data: structuredClone(served), periods: history, questionsMarkdown: '', env: {},
  });
  for (const overlay of [
    { applied: false, operatingPlan: 'dated-opening', reason: 'provider-unavailable' },
    { ...data.liveOverlay, operatingPlan: 'unavailable', operatingPlanNote: 'Invented income hold.' },
  ]) {
    const served = { ...data, liveOverlay: overlay };
    const page = await loadStackPage({ data: served, periods });
    assert.equal(page.status(), 'rendered');
    const { Forecast, recommendation } = page.context();
    assert.equal(Forecast.liveOperatingPlanUnavailable(recommendation, overlay), true);
    const packet = packetFor(served);
    assert.equal(packet.forecast.status, 'unavailable');
    assert.ok(typeof packet.forecast.reason === 'string' && packet.forecast.reason.length > 0);
    assert.deepEqual(packet.actuals.currentPeriodCategories,
      { status: 'unavailable', reason: packet.forecast.reason });
  }
  assert.ok(packetFor(data).actuals.currentPeriodCategories.length > 0, 'available categories remain a list');

  const held = require('./fixtures/figures-inputs/card-paid-held.json');
  assert.equal(held.invented, true);
  const page = await loadStackPage({ data: held.data, periods: held.periods });
  assert.equal(page.status(), 'rendered');
  const { Forecast, recommendation } = page.context();
  assert.equal(Forecast.liveOperatingPlanUnavailable(recommendation, held.data.liveOverlay), false);
  assert.equal(recommendation.cardCoverageUnavailable, true);
  const view = recommendation.payPeriodViews.find(period => period.role === 'active');
  const rows = packetFor(held.data, held.periods).actuals.currentPeriodCategories;
  assert.ok(rows.length > 0, 'a card-only hold preserves Budget rows the page can show');
  assert.deepEqual(rows.map(row => [row.id, row.spent]),
    Array.from(view.householdBudget.filter(row => row && row.label && !row.informational), row => [row.id, row.spent]));
  ok(true, 'the packet names a whole-plan hold but keeps the page’s card-only held Budget rows');
}

async function checkHeldStackBills() {
  const assert = require('node:assert/strict');
  const { loadStackPage } = require('./lib/budget-page-harness');
  const { buildPacket } = require('../scripts/assistant-packet');
  const packetFor = (data, periods) => buildPacket({
    data: structuredClone(data), periods, questionsMarkdown: '', env: {},
  });
  for (const [name, held] of [['card-paid-clear', false], ['card-paid-held', true], ['card-paid-hard-hold', true]]) {
    const { invented, data, periods } = require('./fixtures/figures-inputs/' + name + '.json');
    assert.equal(invented, true);
    const page = await loadStackPage({ data, periods });
    assert.equal(page.status(), 'rendered');
    const view = page.context().recommendation.payPeriodViews.find(period => period.start === page.selectedKey());
    assert.equal(view.timelineRole, 'current');
    assert.match(page.blockHtml('cards'), /Invented card-paid service/);
    const bill = view.bills.find(row => row.label === 'Invented card-paid service');
    assert.equal(bill.stackBillPaid, false);
    const packet = packetFor(data, periods);
    const action = packet.forecast.currentPeriodAction;
    assert.equal(action.status, held ? 'unavailable' : 'ok');
    const projected = action.stackBills?.find(row => row.id === bill.id && row.date === bill.date);
    assert.ok(projected, name + ': assistant keeps the bill the page shows');
    assert.equal(projected.amount, bill.stackBillAmount);
    assert.equal(projected.amountTrust, bill.stackBillAmountTrust);
    assert.equal(projected.stackBillPaid, bill.stackBillPaid);
    assert.equal(projected.stackBillPaymentEvidence, bill.stackBillPaymentEvidence);
    assert.equal(projected.paidCheck, false);
    if (!held) continue;
    assert.equal(packet.forecast.status, 'unavailable');
    assert.equal(packet.forecast.payPeriodTotals.status, 'unavailable');
    assert.equal(packet.forecast.paydayAllocation.status, 'unavailable');
    assert.equal(packet.forecast.predictedEndingBalance.status, 'unavailable');
    assert.deepEqual(Object.keys(action).sort(), ['reason', 'stackBills', 'status']);
    const settled = structuredClone(data);
    settled.settlementEvidenceStatus = { status: 'unavailable', reason: 'invalid-configuration' };
    const settlement = packetFor(settled, periods).forecast;
    assert.equal(settlement.source, 'settlement-evidence');
    assert.deepEqual(Object.keys(settlement.currentPeriodAction).sort(), ['reason', 'status']);
    for (const overlay of [
      { operatingPlan: 'unavailable' },
      { retainedRefresh: {} },
    ]) {
      const blocked = { ...data, liveOverlay: { ...data.liveOverlay, ...overlay } };
      assert.deepEqual(Object.keys(packetFor(blocked, periods).forecast.currentPeriodAction).sort(), ['reason', 'status']);
    }
  }
  ok(true, 'a card hold preserves only page-published Bills rows, not the held action or other gates');
}

(async () => {
  await checkHeldStackBills();
  await checkUnavailableStackCategories();
  if (heldBillsOnly) return;
  {
    const { data } = require('./fixtures/figures-inputs/card-hold-release.json');
    const history = { periods: { all: { months: 1, spending: [] } } };
    const page = await bootPage(data, history);
    vm.runInContext(read('public/stack-sheet.js'), page.sb);
    const sheet = page.sb.StackSheet.html(page.sb.StackBlocks.context(), 'budget:groceries');
    const { packet } = buildPacket(data, history);
    const row = packet.actuals.currentPeriodCategories.find(item => item.id === 'groceries');
    // The invented plan is 150, with 80 posted and one pending grocery charge of 38.
    ok(row?.planned === 150 && row.posted === 80 && row.pending === 38 && row.remaining === 32,
      'the packet counts the pending grocery charge once');
    const words = sheet.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    // 80 posted + 38 pending = 118 of 150: the packet's own parts. The sheet prints no "Left" line.
    ok(words.includes('$' + (row.posted + row.pending) + ' / $' + row.planned) && words.includes('$118 / $150'),
      'the current Budget sheet prints the same spent and planned', words);
    ok(!/\bLeft\b/.test(words), 'the Budget sheet prints no Left line', words);
  }

  {
    const data = invented();
    const cases = [
      { id: 'under', balance: 980, pending: 0, expected: false },
      { id: 'over-with-pending', balance: 980, pending: 40, expected: true },
      { id: 'unresolved', balance: 980, pending: null, expected: null },
      { id: 'over-on-posted', balance: 1020, pending: null, expected: true },
    ];
    data.debts = cases.map(({ id, balance, pending }) => ({
      id, label: id, limit: 1000, balance, pending, pendingUnknown: pending === null,
    }));
    const { packet } = buildPacket(data);
    for (const { id, expected } of cases) {
      const facility = packet.current.debts.facilities.find(row => row.id === id);
      ok(facility && facility.overLimit === expected, 'card limit verdict — ' + id);
    }
  }

  {
    const repayments = name => {
      const { data } = require('./fixtures/figures-inputs/' + name + '.json');
      const packet = require('../scripts/assistant-packet').buildPacket({ data, periods: null, questionsMarkdown: '', env: {} });
      return packet.current.creditRepayments.lines;
    };
    const released = repayments('card-hold-release');
    const card = released.find(line => line.id === 'travelvisa');
    ok(card?.paidBack === 105 && card.target === 25 && card.newChargesUnavailable,
      'the packet copies the current Credit payment and published nonzero target');
    const unknown = released.find(line => line.id === 'cashback');
    // Amendment 3.6: the page's row prints $0 / $0, and the packet says what the page prints. A $0 that only means no
    // confirmed payer debit was found is not a proved zero (forecast-card-period.js, rowPayment), so it is marked unavailable.
    ok(unknown?.paidBack === 0 && unknown.paidBackTrust === 'unavailable' && unknown.target === 0 && unknown.newChargesUnavailable,
      'an unproved zero payment prints 0, marked unavailable, beside the printed 0 target with new charges unavailable');
    const heloc = released.find(line => line.id === 'heloc');
    ok(heloc?.target === 0 && !heloc.newChargesUnavailable, 'a known zero target stays zero');
    const held = repayments('card-paid-held').find(line => line.id === 'travelvisa');
    // A card whose spending cannot be read: its row prints 0 by the earlier ruling (R31), marked unavailable.
    ok(held?.paidBack === 0 && held.paidBackTrust === 'unavailable' && held.target === 0 && held.newChargesUnavailable,
      'a card whose spending cannot be read states what its row prints, 0 marked unavailable');
  }

  const cases = [
    ['invented household with overdraft facilities, PayPal and an applied overlay', invented()],
    ['the committed served document (data.json)', JSON.parse(read('data.json'))],
  ];
  for (const [what, data] of cases) {
    console.log(`\n=== ${what} ===`);
    const page = await bootPage(JSON.parse(JSON.stringify(data)));
    const pkt = buildPacket(data);
    const callsOf = (origin, fn) => ((page.calls[fn] || []).filter(c => c.origin === origin));
    const shellRec = callsOf('shell', 'recommend');
    ok(shellRec.length === 1, 'the Stack shell calls Forecast.recommend once');
    ok(page.errors.length === 0, 'the Stack shell ran without errors', String(page.errors.length));
    const shellContext = page.sb.StackBlocks && page.sb.StackBlocks.context && page.sb.StackBlocks.context();
    ok(!!shellContext && !!shellRec[0] && shellContext.recommendation === shellRec[0].r,
      'the call compared is the one the shell hands to its blocks');
    const aRec = pkt.calls.recommend && pkt.calls.recommend[0];
    ok(!!aRec, 'the packet calls Forecast.recommend');
    if (!shellRec[0] || !aRec) continue;

    // The packet is compared with the Stack shell, the page the household reads.
    const HELD_FLAG = 'collectHeldTransactions';
    const withoutHeld = advice => {
      const copy = JSON.parse(JSON.stringify(advice));
      if (copy.currentPeriodAction) delete copy.currentPeriodAction.heldTransactions;
      // recommend echoes its options; drop only the flag's own echo.
      for (const k of ['planOptions', 'simOptions']) if (copy[k]) delete copy[k][HELD_FLAG];
      return copy;
    };
    for (const [who, pRec] of [['Stack shell', shellRec[0]]]) {
      const okw = (cond, label, detail) => ok(cond, label + ' [' + who + ']', detail);
      okw(pRec.args[1] === aRec.args[1], 'the same as-of date');
      // The packet adds exactly one input, collectHeldTransactions (the held-row to-do list). It may add only
      // currentPeriodAction.heldTransactions: with that one field removed, the packet's whole recommend output
      // must equal the page's, so no figure or tag can move through it.
      const recDiff = diffKeys(pRec.args[2], aRec.args[2]).filter(k => k !== HELD_FLAG);
      okw(recDiff.length === 0, 'identical Forecast.recommend inputs', recDiff.join(', '));
      okw(aRec.args[2][HELD_FLAG] === true && !(HELD_FLAG in pRec.args[2]),
        'only the packet asks for the held-row list; the page never does');
      const outDiff = diffKeys(withoutHeld(pRec.r), withoutHeld(aRec.r));
      okw(outDiff.length === 0, 'the packet\'s recommend output equals the page\'s apart from the held-row list',
        outDiff.join(', '));
      okw(!(pRec.r.currentPeriodAction && 'heldTransactions' in pRec.r.currentPeriodAction),
        'the page\'s advice carries no held-row list');
      // The figures themselves: the packet prints what the page's advice holds.
      const rec = pkt.packet.forecast && pkt.packet.forecast.recommendation;
      okw(rec && cents(rec.weekly) === cents(pRec.r.weekly), 'the weekly recommendation equals the page\'s');
      const peb = pkt.packet.forecast && pkt.packet.forecast.predictedEndingBalance;
      const pageBad = activePeriod(pRec.r) && activePeriod(pRec.r).balanceAfterDeductions;
      okw(!peb || peb.status !== 'ok' || cents(peb.amount) === cents(pageBad),
        'Balance After Deductions equals the page\'s current pay period');
    }
    ok(!('revolvingExtra' in aRec.args[2]) && 'extraFacilities' in aRec.args[2],
      'overdraft facilities reach recommend under the key the engine reads (extraFacilities)');
    const rec = pkt.packet.forecast && pkt.packet.forecast.recommendation;

    // No invented or borrowed trust (#1081 6798337483): Forecast tags
    // neither of these figures, so both read unknown/not-tagged-by-Forecast.
    const cash = pkt.packet.current && pkt.packet.current.spendableHouseholdCash;
    for (const [label, row] of [['spendable household cash', cash], ['weekly recommendation', rec]]) {
      if (!row || row.status === 'unavailable') continue;
      ok(row.trust === 'unknown' && row.trustSource === 'not-tagged-by-Forecast',
        label + ' reads unknown/not-tagged-by-Forecast', String(row.trust) + '/' + String(row.trustSource));
    }
    noTagMoreCertainThanBase(pkt.packet, what);
  }

  console.log('\n=== a household whose only non-zero cash row is the Bills account (#1081 6798337483) ===');
  {
    // Invented values on the served shape: spendable household cash then
    // equals the Bills-account current-balance publication, which may be
    // "posted". That tag describes one account, not the household sum, and
    // must not be borrowed by numeric coincidence.
    const d = JSON.parse(read('data.json'));
    const rows = (d.plan && d.plan.startingCash && d.plan.startingCash.breakdown) || [];
    ok(rows.some(r => r && r.id === 'chequing-a'), 'the served shape holds the Bills account row');
    for (const r of rows) if (r) r.value = r.id === 'chequing-a' ? 1234.56 : 0;
    if (d.plan.startingCash && 'amount' in d.plan.startingCash) d.plan.startingCash.amount = 1234.56;
    const pkt = buildPacket(d);
    const cash = pkt.packet.current && pkt.packet.current.spendableHouseholdCash;
    ok(cash && cash.trust !== 'posted', 'spendable household cash is not tagged posted', cash ? String(cash.trust) : 'none');
    ok(cash && (cash.status === 'unavailable'
      || (cash.trust === 'unknown' && cash.trustSource === 'not-tagged-by-Forecast')),
      'spendable household cash reads unknown/not-tagged-by-Forecast',
      cash ? String(cash.trust) + '/' + String(cash.trustSource) : 'none');
    noTagMoreCertainThanBase(pkt.packet, 'bills-only household');
  }

  console.log('\n=== a refresh rejected before any household date reads unavailable on the Stack page and in the packet ===');
  {
    const d = invented();
    d.liveOverlay = { applied: false, operatingPlan: 'dated-opening', reason: 'provider-unavailable' };
    const page = await bootPage(JSON.parse(JSON.stringify(d)));
    const pkt = buildPacket(d);
    const shellRec = page.calls.recommend.find(c => c.origin === 'shell');
    ok(!!shellRec, 'the Stack shell asks Forecast for the plan');
    const pageUnavailable = page.sb.Forecast.liveOperatingPlanUnavailable(shellRec.r, d.liveOverlay);
    ok(pageUnavailable === true, 'the Stack page reads the current plan unavailable (PA-5 #775)');
    ok(shellRec.args[2].operatingPlan === 'unavailable'
      && pkt.calls.recommend[0].args[2].operatingPlan === 'unavailable',
      'the Stack shell and the packet tell Forecast the effective verdict, unavailable');
    const cash = pkt.packet.current && pkt.packet.current.spendableHouseholdCash;
    ok(cash && cash.status !== 'ok' && cash.current !== true,
      'the packet does not publish the committed opening as current, status ok', cash ? String(cash.status) : 'none');
  }

  {
    const { data } = require('./fixtures/figures-inputs/savings-live-ready.json');
    const build = (served, history) => require('../scripts/assistant-packet').buildPacket({
      data: served, periods: history, env: {}, questionsMarkdown: '',
    });
    for (const [history, reason] of [[null, 'periods-unavailable'], [{ periods: {} }, 'actuals-window-unavailable']]) {
      const actuals = build(data, history).actuals;
      ok(actuals.status === 'unavailable' && actuals.reason === reason && !('spendingTotal' in actuals),
        'historical totals stay unavailable — ' + reason);
      const row = actuals.currentPeriodCategories.find(item => item.id === 'groceries');
      ok(row?.planned === 80 && row.remaining === 60, 'current budget survives missing history — ' + reason);
      const held = build({ ...data, settlementEvidenceStatus: {
        status: 'unavailable', reason: 'invalid-configuration',
      } }, history).actuals.currentPeriodCategories;
      ok(held.status === 'unavailable' && held.reason === 'invalid-configuration',
        'settlement withholding survives missing history — ' + reason);
    }
  }

  console.log('\n=== a withheld settlement outcome publishes no plan on the Stack page and none in the packet (ATLAS-080) ===');
  {
    const d = invented();
    d.settlementEvidenceStatus = { status: 'unavailable', reason: 'invalid-configuration' };
    const page = await bootPage(JSON.parse(JSON.stringify(d)));
    const pkt = buildPacket(d);
    ok(page.errors.length === 0, 'the Stack shell ran without errors');
    ok(!page.calls.recommend || !page.calls.recommend.some(c => c.origin === 'shell'),
      'the Stack shell asks Forecast for no plan');
    const ctx = page.sb.StackBlocks && page.sb.StackBlocks.context && page.sb.StackBlocks.context();
    ok(!!ctx && ctx.recommendation === null, 'the Stack shell hands its blocks no recommendation');
    const f = pkt.packet.forecast;
    ok(f && f.status === 'unavailable' && f.recommendation && f.recommendation.status === 'unavailable',
      'the packet prints the recommendation as unavailable', f ? String(f.status) : 'none');
  }

  {
    const assert = require('node:assert/strict');
    const { data } = require('./fixtures/figures-inputs/stack-card-summary.json');
    const { loadStackPage } = require('./lib/budget-page-harness');
    const page = await loadStackPage({ data });
    const view = page.context().recommendation.payPeriodViews.find(period => period.role === 'active');
    const ids = Array.from(page.blockHtml('cards').matchAll(/data-stack-sheet="budget:([^"]+)"/g), match => match[1]);
    assert.deepEqual(ids, ['groceries', 'other-spending']);
    const amounts = row => [row.id, row.planned, row.spent, row.remaining];
    const expected = ids.map(id => amounts(view.householdBudget.find(row => row.id === id)));
    assert.deepEqual(expected, [['groceries', 450, 827.8, -377.8], ['other-spending', null, 135.94, null]]);
    const packet = require('../scripts/assistant-packet').buildPacket({
      data, periods: { periods: { all: { months: 1, spending: [] } } }, questionsMarkdown: '',
    });
    const checkRows = rows => assert.deepEqual(rows.map(amounts), expected);
    checkRows(packet.actuals.currentPeriodCategories);
    // Restore the old action-list source: the comparator must reject its different membership.
    assert.throws(() => checkRows(page.context().recommendation.currentPeriodAction.categories), assert.AssertionError);
    ok(true, 'packet budget membership and amounts match Stack, and the old row source fails parity');
  }

  {
    const assert = require('node:assert/strict');
    const { date } = require('./ledger-simulator/household');
    const { update, cardPurchase, ITEM } = require('./ledger-simulator/savings-item-remaining-fixture');
    const { loadStackPage } = require('./lib/budget-page-harness');
    const { walk } = require('./lib/served-visibility');
    const Memory = require('../scripts/server-observation-memory');
    const Packet = require('../scripts/assistant-packet');
    const event = cardPurchase();

    const memory = Memory.create(), zeroMemory = Memory.create();
    const cold = await update(memory, event, 0, 29000);
    const charged = await update(memory, event, 1, 29000);
    await update(memory, event, 4, 29000);
    const retained = await update(memory, event, 6, 29000, 30);
    await update(zeroMemory, event, 0, 28084);
    const zero = await update(zeroMemory, event, 1, 28084);
    const held = await update(Memory.create(), event, 0, 50370, 120, input => {
      input.payload.transactions.find(row => row.id === 410000).status = 'unreviewed';
    });
    const paid = structuredClone(charged);
    paid.plan.commitments.find(row => row.id === 'loom').settledOn = date(1);
    const dollar = value => '$' + new Intl.NumberFormat('en-CA', {
      minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2,
    }).format(value);
    for (const [caseName, data, status, amount, funded] of [
      // TL ruling D6 (Dec 19): Remaining is what is funded less what is spent, 9.16 here, not the goal less spent (222.86). The other
      // reserved 251.85 comes out of the pot first: 290.00 - 251.85 = 38.15 funded; 280.84 - 251.85 = 28.99; 503.70 - 251.85 = 251.85.
      ['spend below the goal', charged, 'known', 9.16, 38.15], // 38.15 - 28.99
      ['spend below the goal, thin pot', zero, 'known', 0, 28.99], // 28.99 - 28.99
      ['nothing spent yet', cold, 'known', 38.15, 38.15],
      ['retained Spent', retained, 'withheld', null],
      ['unrelated unreviewed row (no longer a hold)', held, 'known', 251.85, 251.85],
      // The sheet of a goal marked paid prints Remaining with a dash (#2742): withheld, as the sheet's own finished figure says.
      ['owner-paid', paid, 'withheld', null],
    ]) {
      const page = await loadStackPage({ data });
      assert.equal(page.status(), 'rendered', caseName);
      assert.ok(page.blockHtml('cards').includes('data-stack-sheet="savings:' + ITEM + '"'), caseName + ': the item opens a sheet');
      const ctx = page.context();
      const view = ctx.recommendation.payPeriodViews.find(row => row.timelineRole === 'current');
      const detail = view.stackSummary.savings.details.find(row => row.key === ITEM);
      const html = page.sandbox.StackSheet.html(ctx, 'savings:' + ITEM);
      const terms = new Map([...html.matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)]
        .map(([, label, cell]) => [label, walk(cell).text]));
      const { forecast } = Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' });
      const item = forecast.savingsItems.items.find(row => row.id === ITEM);
      const shown = amount === null ? '—' : dollar(amount); // not known, or not published: a dash (#2742)
      assert.equal(terms.get('Remaining'), shown, caseName + ': the served sheet control');
      assert.deepEqual(item.remaining, { status, amount, trust: (detail.completed ? detail.completed.remainingTrust : detail.itemFunding?.remaining.trust) ?? null },
        caseName + ': packet copies the same visible Forecast fact and its trust');
      if (funded !== undefined) assert.equal(terms.get('Funded'), dollar(funded), caseName + ': the hand-worked funded amount');
      // Recorded, not thrown: the cases below still run when the two disagree.
      ok(terms.get('Funded') === (item.fundedAmount == null ? '—' : dollar(item.fundedAmount)),
        'the packet states the Funded amount the page prints — ' + caseName, `${terms.get('Funded')} vs ${item.fundedAmount}`);
      assert.equal(terms.get('Spent')?.split(' · as of ')[0], item.spent.amount == null ? '—' : dollar(item.spent.amount));
      const publishedDate = page.sandbox.StackSheet.savingsRowFacts(ctx, detail)?.retainedAsOf ?? null;
      assert.equal(item.spent.retainedAsOf ?? null, publishedDate);
      if (caseName === 'retained Spent') assert.ok(publishedDate && terms.get('Spent').includes(' · as of '));
      if (caseName === 'owner-paid') assert.ok(detail.ownerPaid && terms.has('Paid'));
      ok(true, 'Savings item agrees on the same served snapshot — ' + caseName);
    }
  }

  console.log(`\n${checks} checks, ${failures} failed`);
  if (failures) process.exit(1);
  console.log('The assistant packet answers the page\'s question.');
})().catch(err => { console.error(err); process.exit(1); });
