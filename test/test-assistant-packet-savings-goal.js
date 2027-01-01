'use strict';
/* The assistant packet states the Goal each open Savings row prints, also where Forecast publishes no funding basis, and dates a held card
 * only where the page prints "As of".
 * `node test/test-assistant-packet-savings-goal.js`
 * An untagged or withheld goal has no fundingBasis, so the packet left its Goal out while the opened sheet printed it.
 * A completed or paid goal gets no planned amount in the packet, though its sheet prints one (owner decision, issue 821, Dec 10).
 * Each world renders the real page and builds the real packet from the same publication; expected amounts are worked by hand.
 * Invented data only.
 */
const assert = require('node:assert/strict');
const Forecast = require('../public/forecast');
const Packet = require('../scripts/assistant-packet');
const Memory = require('../scripts/server-observation-memory');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');
const { walk } = require('./lib/served-visibility');
const { date, providerId } = require('./ledger-simulator/household');
const { debit } = require('./ledger-simulator/savings-contract-fixture');
const { update, cardPurchase } = require('./ledger-simulator/savings-item-remaining-fixture');

let checks = 0, failed = 0;
const same = (actual, expected, label) => {
  checks++;
  try { assert.deepEqual(actual, expected); } catch { failed++; console.log('  FAIL  ' + label + ': ' + JSON.stringify(actual) + ', expected ' + JSON.stringify(expected)); }
};
const current = advice => advice.payPeriodViews.find(view => view.timelineRole === 'current');
async function world(data, edit = () => {}) {
  const original = Forecast.recommend;
  Forecast.recommend = (...args) => { const advice = original.apply(Forecast, args); edit(current(advice).stackSummary); return advice; };
  try {
    const page = await loadStackPage({ data: structuredClone(data), Forecast });
    assert.equal(page.status(), 'rendered');
    return { page, packet: Packet.buildPacket({ data: structuredClone(data), periods: null, env: {}, questionsMarkdown: '' }) };
  } finally { Forecast.recommend = original; }
}
const rowsOf = packet => packet.forecast.savingsItems.items;
// What the household reads: the opened sheet's Goal (Planned on a closed goal), or the card's own row where it does not open.
function printedGoal(page, id) {
  const html = page.sandbox.StackSheet.html(page.context(), 'savings:' + id) || '';
  const terms = new Map([...html.matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)].map(([, label, cell]) => [label, walk(cell).text]));
  return terms.get('Goal') ?? terms.get('Planned') ?? null;
}
const number = text => (text === null || text === '\u2014' ? null : Number(text.replace(/[$,]/g, '')));
// By hand for the named rows, then every row of the packet against the page.
function check(name, { page, packet }, expected, exempt = []) {
  for (const [id, basis] of Object.entries(expected)) same(rowsOf(packet).find(row => row.id === id)?.fundingBasis, basis, name + ', ' + id + ' by hand');
  for (const row of rowsOf(packet)) if (!exempt.includes(row.id)) {
    same(row.fundingBasis?.plannedCost ?? null, number(printedGoal(page, row.id)), name + ', ' + row.id + ': as the page prints it (' + printedGoal(page, row.id) + ')');
  }
}
const LOOM = 'commitment:loom', KITE = 'commitment:kite', GROUP = 'group:invented-project';
const goal = (plannedCost, funded) => ({ plannedCost, funded });
const detailOf = (summary, key) => summary.savings.details.find(row => row.key === key);
const close = input => { input.data.plan.commitments.find(row => row.id === 'kite').settledOn = date(6); };
const grouped = input => {
  input.data.plan.groups = [{ id: 'invented-project', label: 'Invented project' }];
  for (const row of input.data.plan.commitments) if (row.id === 'kite' || row.id === 'loom') row.group = 'invented-project';
};

(async () => {
  // Pot 290.00, two goals of 251.85: kite (day 12) first.
  const day = (n, event = cardPurchase(), edit) => update(Memory.create(), event, n, 29000, 120, edit);
  const bought = await day(1);
  check('open goals', await world(bought), { [LOOM]: goal(251.85, false) });
  // Completed or paid: no planned amount (owner decision, issue 821, Dec 10). The sheet keeps its $251.85, and
  // what the packet had stays: the Completed fact and Spent. Loom, open beside it, keeps its Goal.
  const noPlan = (name, w, completed, spent, sheet = '$251.85') => {
    check(name, w, { [KITE]: null }, [KITE]);
    const row = rowsOf(w.packet).find(entry => entry.id === KITE);
    same([printedGoal(w.page, KITE), row.completed, row.spent.amount], [sheet, completed, spent], name + ': the sheet Goal, the Completed fact and Spent stay');
    same(rowsOf(w.packet).find(entry => entry.id === LOOM)?.fundingBasis?.plannedCost, 251.85, name + ': the open goal beside it keeps its Goal');
  };
  noPlan('kite finished', await world(await day(13)), { trust: 'calculated' }, 0);
  noPlan('kite closed by the owner', await world(await day(8, debit(1, 10000), close)), { trust: 'calculated' }, 100);
  // Finished in an earlier pay period and still listed for its 100 spent: the Completed fact stands (owner, 2027-01-01), still with no planned amount.
  noPlan('kite finished earlier', await world(await day(29, debit(1, 10000))), { trust: 'calculated' }, 100);
  noPlan('kite paid by a linked payment', await world(bought, summary => {
    const detail = detailOf(summary, KITE);
    delete detail.fundingBasis;
    detail.linkedPaid = true;
    detail.commitmentCost = { ...detail.commitmentCost, originalCost: { status: 'known', amount: 251.85 }, paid: { status: 'known', amount: 251.85 } };
  }), null, 0);
  // No basis and no known cost: the sheet falls back to the goal's own amount in the plan.
  check('tally withheld', await world(bought, summary => {
    const detail = detailOf(summary, LOOM);
    delete detail.fundingBasis;
    detail.commitmentCost = { ...detail.commitmentCost, originalCost: { status: 'unknown', amount: null }, taggedSpend: { status: 'withheld', amount: null } };
  }), { [LOOM]: goal(251.85, null) });
  // Nothing tagged, and a pot of another kind: the known cost (300), not the need left on the row (120).
  check('known cost beside a smaller need', await world(bought, summary => {
    const detail = detailOf(summary, LOOM);
    delete detail.fundingBasis;
    detail.commitmentCost = { ...detail.commitmentCost, originalCost: { status: 'known', amount: 300 } };
    summary.savings.items.find(row => row.id === LOOM).needed = 120;
  }), { [LOOM]: goal(300, null) });
  const together = await day(1, cardPurchase(), grouped);
  check('group', await world(together), {});
  // Neither basis nor cost for a group: the sheet falls back to the row's need, 503.70 less the 28.99 spent.
  check('group with no published basis', await world(together, summary => { const detail = detailOf(summary, GROUP); delete detail.fundingBasis; delete detail.goalDisplay; }), { [GROUP]: goal(474.71, null) });
  // A row that opens nothing: its Goal is the need on the card, in whole dollars there.
  const closed = await world(bought, summary => {
    summary.savings.details = summary.savings.details.filter(row => row.key !== LOOM);
    summary.savings.items.find(row => row.id === LOOM).needed = 137.45;
  });
  const card = walk(closed.page.blockHtml('cards')).text;
  same([printedGoal(closed.page, LOOM), /Invented loom \| \$\d+ \| of \$137 /.test(card), rowsOf(closed.packet).find(row => row.id === LOOM).fundingBasis],
    [null, true, goal(137.45, null)], 'a row with no detail: the need its card prints');
  // An open-member Goal Forecast withholds is a dash: never the whole group instead.
  check('group whose open Goal is withheld', await world(together, summary => {
    const detail = detailOf(summary, GROUP);
    detail.goalDisplay = { plannedCost: null, sameRoster: false };
  }), { [GROUP]: null });

  // A yearly bill's tally is marked sheet-only: its Goal stays off the packet with the rest (ruling #1798).
  const w = H.baseWorld();
  w.savingsPool = {};
  w.accounts.find(row => row.id === 'savings').value = 50;
  w.commitments = [{ id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 600, confidence: 'confirmed', sinkingFund: true }];
  w.tags = [{ id: 7721, name: 'Invented pot tag' }];
  w.bills = [...w.bills, { id: 'annual', label: 'Invented annual premium', amount: 120, frequency: 'yearly', month: 10, day: 25,
    firstDue: '2026-10-25', payingAccount: 'chequing-a', jointCash: false, confidence: 'confirmed' }];
  w.links = [{ tagId: 7721, goalRef: { kind: 'yearly-bill', id: 'annual' }, occurrenceDate: '2026-10-25', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a' }),
    H.lm({ date: '2026-10-12', amount: 60, category: 'Shopping', account: 'savings', payee: 'Invented store', tagIds: [7721] })];
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  check('yearly bill beside an untagged goal', await world(data), { 'yearly-bill:annual': null, 'commitment:gift': goal(600, null) }, ['yearly-bill:annual']);

  // A held card: the packet's date and the opened card's "As of" come and go together.
  const cards = require('./fixtures/figures-inputs/stack-card-summary.json').data;
  for (const [name, facts, asOf] of [['held', {}, '2026-08-17'], ['held with its own spending', { independentSpend: true }, null],
    ['held with its own purchase progress', { independentPurchaseProgress: true }, null], ['held with no date', { cardActivityAsOf: undefined }, null]]) {
    const { page, packet } = await world(cards, summary => {
      Object.assign(summary.credit.lines.find(line => line.id === 'cashback'), { cardActivityHold: true, cardActivityAsOf: '2026-08-17', ...facts });
    });
    const line = packet.current.creditRepayments.lines.find(row => row.id === 'cashback');
    const sheet = walk(page.sandbox.StackSheet.html(page.context(), 'card:cashback')).text;
    same([line.status, line.retainedAsOf ?? null, /As of Aug 17/.test(sheet)], ['to-confirm', asOf, asOf !== null], name + ': the date in the packet and on the page');
  }

  same([...new Set(rowsOf((await world(bought)).packet).flatMap(row => [...Object.keys(row), ...Object.keys(row.fundingBasis || {})]))].sort(),
    ['completed', 'funded', 'fundedAmount', 'fundedTrust', 'fundingBasis', 'id', 'label', 'plannedCost', 'remaining', 'spent'], 'no new field');
  console.log(checks + ' checks, ' + failed + ' failed');
  if (!failed) console.log('PASS the packet states the Goal each open Savings row prints, and none for a completed or paid one');
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
