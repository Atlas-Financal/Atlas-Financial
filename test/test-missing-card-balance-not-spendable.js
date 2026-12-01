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
  ['Infinity', Infinity]];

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
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/plan.js'), 'utf8'), ctx);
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

console.log('\n=== 5. mutants: removing the rule brings the full-limit room back ===');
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

console.log(`\n${checks} checks passed`);
