'use strict';
/* #1884: a card whose posted balance is missing or unreadable never publishes its whole credit limit as room.
 *
 * Invented Budget card: limit 1,000, known pending 0. Expected values are written by hand, not computed by the code
 * under test:
 *   posted 0 (a real zero)   used 0,   room 1,000, 0% used
 *   posted 920               used 920, room 80,    92% used
 *   posted missing           used, room, over-limit and % unknown (null); the total credit left is unknown and names
 *                            the card. Before this fix: used 0, room 1,000, total 1,000.
 * A second invented card (posted 200, limit 1,000, room 800) keeps its own known room throughout.
 *
 * Checked through the paths the household reads: Forecast.utilisation (the authority), the Plan page's
 * "Credit left, everywhere" tile (the real page renderer run in a VM), the debt walk's revolving headroom
 * (Forecast.projectDebts, the Plan scoreboard's "Revolving credit left"), and the assistant packet
 * (current.debts and uncertainty.staleOrManualAccounts). No trust tag moves toward certainty: an unknown balance
 * is published as unknown. Then two mutants: removing the unknown-balance rule from utilisation, and from the walk,
 * each brings back the full-limit room.
 *
 * Re-review repairs (Astra findings on 3f7391c6):
 *   1. planned borrowing: a permitted 100 draw on the card for a named invented commitment. Posted 0: capacity
 *      1,000, one 100 draw, feasible. Posted 920: capacity 80. Posted missing: unavailable before any draw (capacity,
 *      borrowed, ending balance and feasible all null), through Forecast.plannedDebt and Forecast.recommend; the
 *      walk's ending state (byId) for the card is null too.
 *   2. over-limit count: the other card posted 1,100 on a 1,000 limit (over). Budget card posted 0: count 1.
 *      Budget card missing: count unknown (null), never 1 or 0; known count 1 published beside it, naming the card.
 *      With the other card under its limit: count unknown, known count 0 (before the fix: 0, read as "none").
 *      Through utilisation, every walk mark, the Plan scoreboard (desktop and stacked) and the assistant packet.
 *   3. a whitespace-only posted balance is unknown, like a missing one; a numeric 0 stays a real zero.
 *
 * Second re-review repair (Sol findings on d92f829b): a balance given as numeric text is admitted as that number.
 *   Budget card posted 92, pending 2, limit 1,000; other card room 800. By hand: used 94, room 906, credit left
 *   1,706; a permitted 100 draw fits (capacity 906) and is feasible. The same answers, as numbers, when the balance
 *   is the text "92", and when balance, pending and limit are all text (" 92 ", "2", "1000"). Before the repair the
 *   text "92" gave used "922", room 78 and a 78 draw marked infeasible. Checked through utilisation, the walk (marks
 *   and ending state), the Plan tile and scoreboard, the assistant packet, plannedDebt and recommend, plus a mutant.
 *

 * Invented data only. `node test/test-missing-card-balance-not-spendable.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../public/forecast.js');
const { readForecastSource, readForecastTrajectorySource } = require('./lib/engine-source');
const { runForecastSource, runForecastTrajectorySource } = require('./lib/engine-scripts');

const ROOT = path.join(__dirname, '..');
let checks = 0;
const ok = (cond, label, detail = '') => {
  assert.ok(cond, `${label}${detail ? ' — ' + detail : ''}`);
  checks++;
  console.log(`  PASS  ${label}`);
};
const eq = (actual, expected, label) => {
  assert.deepEqual(actual, expected, `${label}: ${JSON.stringify(actual)}`);
  checks++;
  console.log(`  PASS  ${label}`);
};

const START = '2026-06-15';
const plan = {
  windowDays: 91, defaults: { targetBuffer: 0 }, startingCash: { amount: 2000 },
  opening: { asOf: START }, income: [], obligations: [], bills: [], commitments: [],
  budget: { basis: 'ytd', categories: [] },
};
const budgetCard = balance => ({ id: 'budget-card', label: 'Invented Budget card', balance, pending: 0, rate: 19.99,
  rateConvention: 'card', structure: 'Revolving — invented', secured: false, limit: 1000 });
const otherCard = () => ({ id: 'other-card', label: 'Invented other card', balance: 200, pending: 0, rate: 19.99,
  rateConvention: 'card', structure: 'Revolving — invented', secured: false, limit: 1000 });
const debts = balance => [budgetCard(balance), otherCard()];
const MISSING = [['null', null], ['undefined', undefined], ['empty string', ''], ['text', 'n/a'], ['NaN', NaN],
  ['Infinity', Infinity], ['one space', ' '], ['whitespace only', ' \t\n '], ['true', true], ['empty list', []]];

console.log('=== 1. Forecast.utilisation: the room authority ===');
{
  const zero = F.utilisation(debts(0), [], plan);
  const z = zero.rows.find(r => r.id === 'budget-card');
  eq([z.posted, z.used, z.available, z.pct, z.overLimit, zero.totalAvailable], [0, 0, 1000, 0, false, 1800],
    'control: a real posted $0 leaves 1,000 of room; credit left 1,800');
  const nine = F.utilisation(debts(920), [], plan);
  const n = nine.rows.find(r => r.id === 'budget-card');
  eq([n.used, n.available, n.pct, nine.totalAvailable], [920, 80, 92, 880],
    'control: posted 920 leaves 80 of room; credit left 880');
  for (const [label, value] of MISSING) {
    const util = F.utilisation(debts(value), [], plan);
    const row = util.rows.find(r => r.id === 'budget-card');
    eq([row.posted, row.used, row.available, row.overLimit, row.overLimitBy, row.pct, row.balanceUnknown],
      [null, null, null, null, null, null, true], `posted ${label}: used, room, over-limit and % are unknown`);
    eq([row.limit, row.pending], [1000, 0], `posted ${label}: the limit and the known pending still stand`);
    eq([util.totalAvailable, util.totalAvailableUnknownFrom], [null, ['budget-card']],
      `posted ${label}: credit left is unknown, not 1,800 or 800, and names the card`);
    eq(util.rows.find(r => r.id === 'other-card').available, 800, `posted ${label}: the other card keeps its 800`);
    ok(!('balanceTrust' in row) && util.totalAvailableTrust === undefined,
      `posted ${label}: no estimated or calculated tag is put on the unknown room`);
  }
  const action = { debtId: 'budget-card', status: 'done' };
  eq(F.resolveActions({ ...plan, actions: [action] }, debts(null), []).map(a => a.status), ['open'],
    'a limit action on the card stays open while its balance is unknown');
  eq(F.resolveActions({ ...plan, actions: [action] }, debts(0), []).map(a => a.status), ['done'],
    'control: the same action is done when the card is known to be under its limit');
  eq([F.publicationTotals({ plan, debts: debts(null), revolvingExtra: [], income: [], assets: [], commitments: [] }).creditLeft,
    F.publicationTotals({ plan, debts: debts(0), revolvingExtra: [], income: [], assets: [], commitments: [] }).creditLeft],
  [null, 1800], 'publicationTotals.creditLeft: unknown with the balance missing, 1,800 for a real zero');
}

console.log('\n=== 2. the debt walk: revolving headroom on every mark ===');
{
  const zero = F.projectDebts(plan, debts(0), START, {});
  eq(zero.marks[0].headroom, 1800, 'control: day-zero headroom 1,800 with a real zero');
  const nine = F.projectDebts(plan, debts(920), START, {});
  eq(nine.marks[0].headroom, 880, 'control: day-zero headroom 880 with posted 920');
  const missing = F.projectDebts(plan, debts(null), START, {});
  ok(missing.marks.length > 1 && missing.marks.every(m => m.headroom === null
    && JSON.stringify(m.headroomUnknownFrom) === JSON.stringify(['budget-card'])),
  'headroom is unknown on every mark and names the card (before: 1,800 on day zero)',
  JSON.stringify(missing.marks.map(m => m.headroom)));
  ok(missing.marks.every(m => {
    const card = m.debts.find(d => d.id === 'budget-card');
    return card.balance === null && card.available === null && card.overLimit === null && m.consumer === null;
  }), 'the card\'s balance, room and over-limit, and consumer debt, are unknown on every mark (never $0 owed)');
  ok(missing.marks.every((m, i) => JSON.stringify(m.debts.find(d => d.id === 'other-card'))
    === JSON.stringify(zero.marks[i].debts.find(d => d.id === 'other-card'))),
  'the other card\'s whole row is identical to the control on every mark');
  ok(!missing.crossings.some(c => c.id === 'budget-card') && missing.crossingsUnknownFrom.includes('budget-card'),
    'no limit crossing is dated for the card; it is named as unknown');
}

// Page formatters, written independently with the same output shape as public/app.js.
const money = n => ((typeof n === 'number') && Number.isFinite(n))
  ? (n < 0 ? '−$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-CA') : 'Unknown';
const money2 = n => (n < 0 ? '−$' : '$') + Math.abs(Number(n)).toLocaleString('en-CA', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
});
function capturePlanTiles(d) {
  const stop = new Error('captured');
  let html = null;
  const nodes = {};
  const ctx = { escapeHtml: require('./app-escape-html'), Forecast: F, console, money, money2, module: { exports: {} },
    App: { once() {}, register() {}, boot() {} }, document: { getElementById: () => null }, Event: function Event() {},
    $: id => {
      if (!nodes[id]) {
        nodes[id] = { dataset: {}, setAttribute() {} };
        if (id === 'snapshot-tiles') {
          Object.defineProperty(nodes[id], 'innerHTML', { configurable: true,
            set(value) { html = value; throw stop; } });
        }
      }
      return nodes[id];
    },
  };
  vm.createContext(ctx);
  vm.runInContext(require('./lib/plan-source').withBoot(fs.readFileSync(path.join(ROOT, 'public/plan.js'), 'utf8')), ctx);
  try { ctx.renderPlanSettlementUnavailable(d, 'invented'); } catch (e) { if (e !== stop) throw e; }
  assert.notEqual(html, null, 'the Plan page reached its snapshot tiles');
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
const pageWorld = balance => ({
  meta: { asOf: START, coverage: 'Invented coverage', transactions: 1, statements: 1, disclaimer: 'Invented.' },
  debts: debts(balance), assets: [], revolvingExtra: [], plan,
});

console.log('\n=== 3. the Plan page: Credit left, everywhere ===');
{
  ok(capturePlanTiles(pageWorld(0)).includes('Credit left, everywhere $1,800'), 'control: a real zero prints $1,800');
  ok(capturePlanTiles(pageWorld(920)).includes('Credit left, everywhere $880'), 'control: posted 920 prints $880');
  const missing = capturePlanTiles(pageWorld(null));
  ok(missing.includes('Credit left, everywhere Unknown'), 'a missing balance prints Unknown', missing);
  ok(!missing.includes('$1,800') && !missing.includes('$1,000'), 'neither the full limit nor 1,800 is printed');
}

console.log('\n=== 4. the assistant packet ===');
{
  const fx = require('./fixtures/budget-surface-data.js');
  const Assistant = require('../scripts/assistant-packet.js');
  const build = balance => {
    const data = fx.served();
    const card = data.debts.find(d => d.limit != null && !d.secured);
    Object.assign(card, { balance, pending: 0, limit: 1000 });
    const packet = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '', now: '2026-08-20T18:00:00.000Z', env: {} });
    return { id: card.id, debts: packet.current.debts, uncertainty: packet.uncertainty.staleOrManualAccounts };
  };
  const zero = build(0);
  const zr = zero.debts.facilities.find(r => r.id === zero.id);
  eq([zr.used, zr.available, zero.debts.totalAvailableCredit, zr.balanceUnknown], [0, 1000, 1000, undefined],
    'control: a real zero — used 0, room 1,000, total 1,000');
  const nine = build(920);
  const nr = nine.debts.facilities.find(r => r.id === nine.id);
  eq([nr.used, nr.available, nine.debts.totalAvailableCredit], [920, 80, 80], 'control: posted 920 — room 80');
  for (const [label, value] of MISSING) {
    const missing = build(value);
    const row = missing.debts.facilities.find(r => r.id === missing.id);
    eq([row.posted, row.used, row.available, row.overLimit, row.utilizationPct, row.trust, row.balanceUnknown],
      [null, null, null, null, null, 'unknown', true],
      `posted ${label}: the facility row withholds used and room, trust unknown`);
    eq(row.limit, 1000, `posted ${label}: the limit is still shown`);
    eq([missing.debts.totalAvailableCredit, missing.debts.totalAvailableCreditUnknownFrom], [null, [missing.id]],
      `posted ${label}: total available credit is unknown (not 1,000) and names the card`);
    const said = missing.uncertainty.find(u => u.id === missing.id && u.kind === 'unknown-balance');
    ok(said && /could not be read/.test(said.note) && /limit is not money available to spend/.test(said.note),
      `posted ${label}: the assistant is told plainly the balance could not be read and the limit is not spendable`);
  }
  ok(!zero.uncertainty.some(u => u.kind === 'unknown-balance'), 'control: nothing is flagged for a real zero');
}

// ---------------------------------------------------------------------------------------------------------------
// Re-review repairs. Hand-written expectations; invented figures only.
const drawPlan = { ...plan, commitments: [{ id: 'gap-item', label: 'Invented commitment', date: '2026-07-01',
  amount: 100, confidence: 'confirmed' }] };
const drawOpts = balance => ({ allowPlannedDebt: true, plannedDebtFacility: 'budget-card',
  plannedDebtPurposes: ['gap-item'], plannedDebtAmounts: { 'gap-item': 100 }, plannedDebtPayment: 50,
  debts: debts(balance), weeklyVariable: 0 });
const recommendOpts = balance => ({ ...drawOpts(balance), scenario: 'expected', targetBuffer: 0, extraDebtMonthly: 0,
  incomeOverrides: {}, disabled: [] });
const draw = pd => [pd.capacity, pd.borrowed, (pd.draws || []).map(d => d.amount), pd.feasible];

console.log('\n=== 6. planned borrowing: capacity and the ending verdict (finding 1) ===');
{
  const zero = F.plannedDebt(drawPlan, START, drawOpts(0));
  eq(draw(zero), [1000, 100, [100], true], 'control: a real zero — capacity 1,000, one 100 draw, feasible');
  eq(zero.endingBalance, 0, 'control: a real zero — the card ends at 0 once the draw is repaid');
  eq(draw(F.plannedDebt(drawPlan, START, drawOpts(920))), [80, 80, [80], false],
    'control: posted 920 — capacity 80, the 100 draw capped at 80, and the walk crosses the limit so not feasible');
  eq(draw(F.recommend(drawPlan, START, recommendOpts(0)).plannedDebt), [1000, 100, [100], true],
    'control: Forecast.recommend embeds the same real-zero answer');
  for (const [label, value] of MISSING) {
    const pd = F.plannedDebt(drawPlan, START, drawOpts(value));
    eq([pd.status, pd.reason, pd.facilityId, pd.permitted, pd.capacity, pd.borrowed, pd.draws, pd.endingBalance,
      pd.interest, pd.feasible],
    ['unavailable', 'facility-balance-unknown', 'budget-card', null, null, null, [], null, null, null],
    `posted ${label}: plannedDebt is unavailable before any draw — no capacity, draw, ending balance or verdict (before: 1,000, 100, feasible)`);
    const rec = F.recommend(drawPlan, START, recommendOpts(value)).plannedDebt;
    eq([rec.status, rec.capacity, rec.borrowed, rec.feasible], ['unavailable', null, null, null],
      `posted ${label}: Forecast.recommend publishes the same unavailable planned-debt answer`);
  }
  const walkZero = F.projectDebts(plan, debts(0), START, {});
  const walkMissing = F.projectDebts(plan, debts(null), START, {});
  eq(walkZero.byId['budget-card'].balance, 0, 'control: the walk ends the real-zero card at 0');
  eq(['balance', 'postedBalance', 'paid', 'interest', 'firstOver'].map(k => walkMissing.byId['budget-card'][k]),
    [null, null, null, null, null], 'the walk\'s ending state for the unreadable card is unknown, never $0 owed');
  const ending = s => ['balance', 'postedBalance', 'paid', 'interest', 'firstOver'].map(k => s[k]);
  eq(ending(walkMissing.byId['other-card']), ending(walkZero.byId['other-card']),
    'the other card\'s ending state is unchanged');
}

const overCard = () => ({ ...otherCard(), balance: 1100 });
const overDebts = balance => [budgetCard(balance), overCard()];
console.log('\n=== 7. the over-limit count (finding 2) ===');
{
  const zero = F.utilisation(overDebts(0), [], plan);
  eq([zero.overLimitCount, zero.overLimitKnownCount, zero.overLimitUnknownFrom], [1, undefined, undefined],
    'control: the other card over its limit and the Budget card a real zero — count 1, nothing qualified');
  eq(F.utilisation(debts(0), [], plan).overLimitCount, 0, 'control: neither card over — count 0');
  for (const [label, value] of MISSING) {
    const over = F.utilisation(overDebts(value), [], plan);
    eq([over.overLimitCount, over.overLimitKnownCount, over.overLimitUnknownFrom], [null, 1, ['budget-card']],
      `posted ${label}: with the other card over, the count is unknown (not 1), 1 known, the card named`);
    const under = F.utilisation(debts(value), [], plan);
    eq([under.overLimitCount, under.overLimitKnownCount, under.overLimitUnknownFrom], [null, 0, ['budget-card']],
      `posted ${label}: with the other card under, the count is unknown (before: 0, "none"), 0 known`);
  }
  const wZero = F.projectDebts(plan, overDebts(0), START, {});
  eq(wZero.marks[0].overLimitCount, 1, 'control: the walk counts the over-limit card on day zero');
  const wMissing = F.projectDebts(plan, overDebts(null), START, {});
  ok(wMissing.marks.every(m => m.overLimitCount === null && m.overLimitKnownCount === 1
    && JSON.stringify(m.overLimitUnknownFrom) === '["budget-card"]'),
  'every walk mark: count unknown, 1 known, the card named', JSON.stringify(wMissing.marks.map(m => m.overLimitCount)));
  const wUnder = F.projectDebts(plan, debts(null), START, {});
  ok(wUnder.marks.every(m => m.overLimitCount === null && m.overLimitKnownCount === 0),
    'every walk mark with the other card under: count unknown (before: 0), 0 known');
  ok(wMissing.marks.every(m => m.interestToDate === null) && wZero.marks.some(m => m.interestToDate > 0),
    'interest to date is unknown on every mark: the card\'s interest was walked from $0 (control: known interest)');
}

console.log('\n=== 8. the Plan scoreboard, desktop and stacked (finding 2, the path the household reads) ===');
function renderScoreboard(cards) {
  const els = {};
  const el = id => new Proxy({ id, innerHTML: '', style: {}, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } } },
  { get(t, k) { return k in t ? t[k] : () => null; } });
  const ctx = vm.createContext({ Forecast: F, console, setTimeout, clearTimeout, addEventListener() {},
    getComputedStyle() { return { getPropertyValue() { return ''; } }; },
    requestAnimationFrame() { return 0; }, cancelAnimationFrame() {},
    ResizeObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    document: { addEventListener() {}, querySelectorAll() { return []; }, querySelector() { return null; },
      getElementById(id) { return els[id] || (els[id] = el(id)); },
      createElement() { return el('x'); }, createElementNS() { return el('x'); },
      createTextNode() { return el('t'); }, documentElement: { dataset: {}, style: {} }, body: el('body') },
    window: { addEventListener() {}, matchMedia() { return { matches: false, addEventListener() {} }; } },
    localStorage: { getItem() { return null; }, setItem() {} }, location: { pathname: '/' } });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8'), ctx);
  vm.runInContext('App.boot = () => {};', ctx);
  vm.runInContext(require('./lib/plan-source').withBoot(fs.readFileSync(path.join(ROOT, 'public/plan.js'), 'utf8')), ctx);
  const pagePlan = { ...plan, defaults: { targetBuffer: 200, extraDebtMonthly: 0, scenario: 'expected' },
    income: [{ id: 'payroll', label: 'Invented payroll', frequency: 'biweekly', anchor: '2026-06-12', amount: 2000,
      confidence: 'estimated' }] };
  ctx.served = { meta: { asOf: START }, plan: pagePlan, debts: cards, revolvingExtra: [] };
  vm.runInContext('Object.assign(state, served.plan.defaults, { debts: served.debts });', ctx);
  try { vm.runInContext('renderPlan(served, null, null)', ctx); } catch (e) { /* DOM stub limit after the scoreboard */ }
  const table = (els['score-table'] || {}).innerHTML || '';
  const pick = label => {
    const row = (table.split('<td>' + label + '</td>')[1] || '').split('</tr>')[0];
    const desktop = [...row.matchAll(/<td class="num[^"]*">([^<]*)<\/td>/g)].map(m => m[1]);
    const stacked = ((els['score-cards'] || {}).innerHTML || '').split('<span>' + label + '</span><span>').slice(1)
      .map(part => part.split('</span>')[0]);
    return { desktop, stacked };
  };
  return Object.assign(pick('Facilities over limit'), { revolving: pick('Revolving credit left'),
    tiles: (els['snapshot-tiles'] || {}).innerHTML || '' });
}
{
  const zeroUnder = renderScoreboard(debts(0));
  eq([zeroUnder.desktop[0], zeroUnder.stacked[0]], ['—', 'none'], 'control: no card over — desktop "—", stacked "none"');
  const zeroOver = renderScoreboard(overDebts(0));
  eq([zeroOver.desktop[0], zeroOver.stacked[0]], ['1', '1'], 'control: the other card over — 1 on both');
  for (const [label, cards] of [['other card under', debts(null)], ['other card over', overDebts(null)]]) {
    const shown = renderScoreboard(cards);
    ok(shown.desktop.length === 4 && shown.stacked.length === 4
      && shown.desktop.every(v => v === 'unavailable') && shown.stacked.every(v => v === 'unavailable'),
    `posted missing, ${label}: every column says unavailable, never "none", "—" or a count that leaves the card out`,
    JSON.stringify(shown));
  }
}

console.log('\n=== 9. the assistant packet\'s over-limit count (finding 2) ===');
{
  const fx = require('./fixtures/budget-surface-data.js');
  const Assistant = require('../scripts/assistant-packet.js');
  const build = balance => {
    const data = fx.served();
    const card = data.debts.find(d => d.limit != null && !d.secured);
    Object.assign(card, { balance, pending: 0, limit: 1000 });
    for (const d of data.debts) if (d !== card && d.limit != null) Object.assign(d, { balance: 0, pending: 0 });
    return { id: card.id, debts: Assistant.buildPacket({ data, periods: null, questionsMarkdown: '',
      now: '2026-08-20T18:00:00.000Z', env: {} }).current.debts };
  };
  const zero = build(0);
  eq([zero.debts.overLimitCount, zero.debts.overLimitKnownCount], [0, undefined], 'control: a real zero — count 0');
  const over = build(1100);
  eq(over.debts.overLimitCount, 1, 'control: posted 1,100 on a 1,000 limit — count 1');
  for (const [label, value] of MISSING) {
    const missing = build(value);
    eq([missing.debts.overLimitCount, missing.debts.overLimitKnownCount, missing.debts.overLimitUnknownFrom],
      [null, 0, [missing.id]], `posted ${label}: the assistant gets an unknown count (not 0), 0 known, the card named`);
  }
}

console.log('\n=== 10. mutants: removing the rule brings the full-limit room back ===');
{
  const FROM = '      if (knownAmount(x.balance) === null) return {';
  const src = readForecastSource();
  eq(src.split(FROM).length - 1, 1, 'the utilisation rule appears once, so the mutant is aimed');
  const sandbox = { module: { exports: {} } };
  runForecastSource(src.replace(FROM, '      if (false) return {'), sandbox, { filename: 'forecast-mutant.js' });
  const mutant = sandbox.module.exports.utilisation(debts(null), [], plan);
  eq([mutant.rows[0].available, mutant.totalAvailable], [1000, 1800],
    'mutant utilisation publishes the whole 1,000 limit as room again (the #1884 defect), so section 1 would fail');

  const WALK = '      .filter(x => x && !x.secured && knownAmount(x.balance) === null).map(x => x.id));';
  const trajectory = readForecastTrajectorySource();
  eq(trajectory.split(WALK).length - 1, 1, 'the walk rule appears once, so the mutant is aimed');
  const walkBox = { module: { exports: {} } };
  runForecastTrajectorySource(trajectory.replace(WALK, '      .filter(() => false).map(x => x.id));'), walkBox,
    { filename: 'forecast-trajectory-mutant.js' });
  const walk = walkBox.module.exports.projectDebts(plan, debts(null), START, {});
  eq(walk.marks[0].headroom, 1800, 'mutant walk publishes 1,800 of headroom again, so section 2 would fail');
}

console.log('\n=== 11. mutants for the re-review repairs: each brings its finding back ===');
{
  const forecastMutant = (pairs, name) => {
    let src = readForecastSource();
    for (const [from, to] of pairs) {
      eq(src.split(from).length - 1, 1, `${name}: the mutated text appears once, so the mutant is aimed`);
      src = src.replace(from, to);
    }
    const box = { module: { exports: {} } };
    runForecastSource(src, box, { filename: 'forecast-mutant.js' });
    return box.module.exports;
  };
  const trajectoryMutant = (from, to, name) => {
    const src = readForecastTrajectorySource();
    eq(src.split(from).length - 1, 1, `${name}: the mutated text appears once, so the mutant is aimed`);
    const box = { module: { exports: {} } };
    runForecastTrajectorySource(src.replace(from, to), box, { filename: 'forecast-trajectory-mutant.js' });
    return box.module.exports;
  };

  const noDrawGuard = forecastMutant([
    ['    if (facility && knownAmount(facility.balance) === null) return {', '    if (false) return {'],
    ['    if (pendingUnknown(facility) || knownAmount(facility.balance) === null) return 0;',
      '    if (pendingUnknown(facility)) return 0;'],
  ], 'planned-borrowing guard');
  const pd = noDrawGuard.plannedDebt(drawPlan, START, drawOpts(null));
  eq([pd.capacity, pd.borrowed], [1000, 100],
    'mutant without the planned-borrowing guard sizes a 100 draw from the whole 1,000 limit again, so section 6 would fail');

  const noEndingNull = trajectoryMutant('        if (pubById[id]) pubById[id] = {', '        if (false) pubById[id] = {',
    'ending-state rule');
  eq(noEndingNull.projectDebts(plan, debts(null), START, {}).byId['budget-card'].balance, 0,
    'mutant without the ending-state rule ends the unreadable card at $0 owed again, so section 6 would fail');

  const countOnlyTrue = forecastMutant([['      overLimitCount: overLimitUnknownFrom.length ? null : overLimitKnownCount,',
    '      overLimitCount: overLimitKnownCount,']], 'utilisation count');
  eq(countOnlyTrue.utilisation(debts(null), [], plan).overLimitCount, 0,
    'mutant utilisation counts only known over-limit cards and publishes 0 again, so section 7 would fail');

  const walkCountOnlyTrue = trajectoryMutant(
    '          overLimitCount: mark.overLimitCount == null || overLimitUnknownFrom.length ? null',
    '          overLimitCount: mark.overLimitCount == null ? null', 'walk count');
  eq(walkCountOnlyTrue.projectDebts(plan, debts(null), START, {}).marks[0].overLimitCount, 0,
    'mutant walk counts only known over-limit cards and publishes 0 ("none") again, so sections 7 and 8 would fail');

  const blankIsZero = forecastMutant([[
    "    if (typeof value === 'string' ? value.trim() === '' : typeof value !== 'number') return null;",
    "    if (value === null || value === undefined || value === '') return null;"]], 'blank balance');
  const blank = blankIsZero.utilisation(debts(' '), [], plan);
  eq([blank.rows[0].available, blank.totalAvailable], [1000, 1800],
    'mutant shared qualification reads a whitespace-only balance as a real zero and publishes the whole limit again');
  eq(blankIsZero.utilisation(debts(0), [], plan).totalAvailable, 1800, 'the numeric-zero control is the same either way');
}

console.log('\n=== 12. numeric text is admitted as its number, with pending, on every path (Sol finding) ===');
const textCard = (balance, pending, limit) => ({ ...budgetCard(balance), pending, limit });
const SPELLINGS = [['numbers', 92, 2, 1000], ['balance as text', '92', 2, 1000],
  ['balance, pending and limit as text', ' 92 ', '2', '1000']];
const textDebts = (b, p, l) => [textCard(b, p, l), otherCard()];
const textOpts = (b, p, l) => ({ ...drawOpts(0), debts: textDebts(b, p, l) });
{
  for (const [label, b, p, l] of SPELLINGS) {
    const util = F.utilisation(textDebts(b, p, l), [], plan);
    const row = util.rows.find(r => r.id === 'budget-card');
    eq([row.posted, row.pending, row.used, row.available, row.limit, util.totalAvailable],
      [92, 2, 94, 906, 1000, 1706], `${label}: utilisation — used 94 (never "922"), room 906, credit left 1,706, all numbers`);
    const walk = F.projectDebts(plan, textDebts(b, p, l), START, {});
    const day0 = walk.marks[0].debts.find(d => d.id === 'budget-card');
    eq([day0.balance, day0.available, walk.marks[0].headroom], [94, 906, 1706],
      `${label}: walk day zero — balance 94, room 906, headroom 1,706`);
    ok(typeof walk.byId['budget-card'].balance === 'number' && walk.byId['budget-card'].balance > 94,
      `${label}: the walk's ending balance is a number (interest added on 94), never text`,
      JSON.stringify(walk.byId['budget-card'].balance));
    const pd = F.plannedDebt(drawPlan, START, textOpts(b, p, l));
    eq([pd.capacity, pd.borrowed, pd.draws.map(d => d.amount), pd.feasible, typeof pd.endingBalance],
      [906, 100, [100], true, 'number'], `${label}: plannedDebt — capacity 906, one 100 draw, feasible, numeric ending`);
    const rec = F.recommend(drawPlan, START, { ...textOpts(b, p, l), scenario: 'expected', targetBuffer: 0,
      extraDebtMonthly: 0, incomeOverrides: {}, disabled: [] }).plannedDebt;
    eq([rec.capacity, rec.borrowed, rec.feasible], [906, 100, true], `${label}: Forecast.recommend embeds the same answer`);
    const tile = capturePlanTiles({ ...pageWorld(0), debts: textDebts(b, p, l) });
    ok(tile.includes('Credit left, everywhere $1,706'), `${label}: the Plan tile prints $1,706`, tile);
    const board = renderScoreboard(textDebts(b, p, l));
    eq([board.revolving.desktop[0], board.revolving.stacked[0]], ['$1,706', '$1,706'],
      `${label}: the Plan scoreboard's Revolving credit left today is $1,706 on the table and the stacked card`);
  }
  const fx = require('./fixtures/budget-surface-data.js');
  const Assistant = require('../scripts/assistant-packet.js');
  const packetRow = (b, p, l) => {
    const data = fx.served();
    const card = data.debts.find(d => d.limit != null && !d.secured);
    Object.assign(card, { balance: b, pending: p, limit: l });
    const packet = Assistant.buildPacket({ data, periods: null, questionsMarkdown: '', now: '2026-08-20T18:00:00.000Z', env: {} });
    return packet.current.debts.facilities.find(r => r.id === card.id);
  };
  for (const [label, b, p, l] of SPELLINGS) {
    const r = packetRow(b, p, l);
    eq([r.posted, r.pending, r.used, r.available, r.limit], [92, 2, 94, 906, 1000],
      `${label}: the assistant packet's facility row — used 94, room 906, all numbers`);
  }
}

console.log('\n=== 13. mutant: without admission, text joins instead of adding ===');
{
  const FROM = "      for (const k of ['balance', 'pending', 'limit']) if (d && typeof d[k] === 'string'";
  const src = readForecastSource();
  eq(src.split(FROM).length - 1, 1, 'the admission rule appears once, so the mutant is aimed');
  const box = { module: { exports: {} } };
  runForecastSource(src.replace(FROM, "      for (const k of []) if (d && typeof d[k] === 'string'"), box,
    { filename: 'forecast-mutant.js' });
  const row = box.module.exports.utilisation(textDebts('92', 2, 1000), [], plan).rows[0];
  eq([row.used, row.available], ['922', 78], 'mutant joins "92" and 2 into "922" and publishes 78 of room (the Sol defect)');
  eq(box.module.exports.plannedDebt(drawPlan, START, textOpts('92', 2, 1000)).capacity, 78,
    'mutant sizes planned borrowing from 78, so section 12 would fail');
}

console.log('\n=== 14. the pay-down order reads the admitted number (Sol finding at e0052d15) ===');
// Invented: one eligible revolving card, posted 92, pending 2, under the owner-stated highest-interest policy. By hand,
// it owes 94 whichever way the amounts are written; a blank balance is unknown, so the order is unavailable.
const priorityPlan = { nextDollar: { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' } };
const priorityCard = (balance, pending) => ({ ...budgetCard(balance), pending });
{
  for (const [label, b, p] of [['numbers', 92, 2], ['balance as text', '92', 2], ['balance and pending as text', ' 92 ', '2']]) {
    const r = F.debtPriority(priorityPlan, [priorityCard(b, p)]);
    eq([r.status, r.target && r.target.id, r.target && r.target.balance], ['ready', 'budget-card', 94],
      `${label}: debtPriority targets the card owing 94 (never 922, never clear)`);
  }
  for (const [label, value] of [['one space', ' '], ['empty string', ''], ['null', null]]) {
    eq(F.debtPriority(priorityPlan, [priorityCard(value, 2)]).status, 'unavailable',
      `posted ${label}: debtPriority is unavailable (the balance is unknown), never owing 2`);
  }
  const FROM = "      d = { ...d, balance: posted, ...(typeof d.pending === 'string'";
  const src = readForecastSource();
  eq(src.split(FROM).length - 1, 1, 'the pay-down admission appears once, so the mutant is aimed');
  const box = { module: { exports: {} } };
  runForecastSource(src.replace(FROM, "      d = { ...d, ...(false && typeof d.pending === 'string'"), box,
    { filename: 'forecast-mutant.js' });
  eq(box.module.exports.debtPriority(priorityPlan, [priorityCard('92', 2)]).target.balance, 922,
    'mutant reads the raw text and orders the card as owing 922 again (the Sol defect), so this section would fail');
}

console.log(`\n${checks} checks passed`);
