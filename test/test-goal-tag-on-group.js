'use strict';
/* #2536: a goal tag on a Lunch Money group, or on all its members, counts for the purchase and the return in it (OD-062).
 * Invented household: pay 1,000 on Oct 9 and 500 on Oct 13, Budget 200, groceries 120, a trip of 600. In one group a purchase of 90
 * (Oct 12) and its return of 30 (Oct 14). By hand: the trip has 90 - 30 = 60 spent and 600 - 60 = 540 left, Other spending has nothing.
 * Surplus: 1500 - 200 = 1300 while the period runs, 1500 - 120 = 1380 saved. The list gives a group as one line with its members
 * inside it, or as the line and its members' own rows. Both must read the same.
 * `node test/test-goal-tag-on-group.js` */
const assert = require('node:assert/strict');
const { observation, buy } = require('./test-one-doubtful-card-payment');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const Live = require('../scripts/live-plan'), Packet = require('../scripts/assistant-packet'), Memory = require('../scripts/server-observation-memory');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');

const START = '2026-10-09', TRIP = 7001, GIFTS = 7002, GROUP = 88000;
const goals = [['trip', TRIP, 600, '2026-11-20'], ['gifts', GIFTS, 400, '2026-12-10']];
const bought = (day, amount, tagIds = [], more = {}) => ({ day, account: 'chequing-b', amount, category: 'Uncategorised', payee: 'Invented airline', tagIds, ...more });
const PAIR = [bought(12, 90), bought(14, -30)];

function reading(today, form, tags, members, { change } = {}) {
  const rows = members.map((row, i) => ({ id: GROUP + 1 + i, raw: { group_parent_id: GROUP }, ...row }));
  return observation(today, [buy(10, 120), rows], { minimum: 0, edit(w) {
    w.commitments = goals.map(([id, , amount, date]) => ({ id, label: 'Invented ' + id, date, amount, confidence: 'confirmed', sinkingFund: true }));
    w.tags = goals.map(([id, tag]) => ({ id: tag, name: 'Invented ' + id }));
    w.links = goals.map(([id, tagId, , date]) => ({ tagId, goalRef: { kind: 'commitment', id }, occurrenceDate: date, effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }));
    const own = w.transactions.filter(row => row.group_parent_id === GROUP), cents = own.reduce((sum, row) => sum + Math.round(row.amount * 100), 0);
    const line = { ...own.at(-1), id: GROUP, amount: (cents / 100).toFixed(2), group_parent_id: null, is_group_parent: true, plaid_account_id: null, manual_account_id: null,
      category_id: own[0].category_id, tag_ids: tags, children: own.map(row => ({ ...row, manual_account_id: null })) };
    if (form === 'line') w.transactions = w.transactions.filter(row => row.group_parent_id !== GROUP);
    w.transactions.push(line);
    change?.(line);
  } });
}
async function figures(form, tags, members, options) {
  const { data } = Live.fromObservation(reading(20, form, tags, members, options)), page = await loadStackPage({ data });
  const sheet = stripMarkup(page.sandbox.StackSheet.html(page.context(), 'savings:commitment:trip'));
  const told = Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' }).forecast.savingsItems.items.find(item => item.id === 'commitment:trip');
  const card = stripMarkup(page.blockHtml('cards').match(/<li[^>]*data-stack-sheet="savings:commitment:trip"[\s\S]*?<\/li>/)[0]);
  const view = page.context().recommendation.payPeriodViews.find(one => one.start === START);
  const input = reading(23, form, tags, members, options);
  const saved = Pg.project(History.captureClosing(input, { now: () => new Date(input.payload.fetchedAt) })).content.publication.closeStackSurplus.amount;
  return { card: /\$\d+ spent of \$600/.exec(card)?.[0] || '-', sheet: /Spent (\S+)/.exec(sheet)?.[1], assistant: told.spent?.amount ?? null, left: told.remaining?.amount ?? null,
    other: view.householdBudget.find(row => row.id === 'other-spending')?.spent ?? 0, surplus: view.stackSummary.surplus.amount, saved };
}
const of = (spent, other = 0, surplus = 1300, saved = 1380) => ({ card: `$${spent} spent of $600`, sheet: '$' + spent, assistant: spent, left: 600 - spent, other, surplus, saved });
const unknown = (other, surplus, saved) => ({ card: '-', sheet: '—', assistant: null, left: null, other, surplus, saved });

(async () => {
  let checks = 0;
  const failed = [];
  const same = async (name, hand, ...args) => {
    checks++;
    try { assert.deepEqual(await figures(...args), hand); } catch (error) { failed.push(`${name}, ${args[0]}: ${error.message}`); }
  };
  for (const form of ['line', 'rows']) {
    await same('the tag on the group only', of(60), form, [TRIP], PAIR);
    await same('the tag on the group and on both members', of(60), form, [TRIP], PAIR.map(row => ({ ...row, tagIds: [TRIP] })));
    // The tech lead's ruling of December 27, 2026: the group counts when the tag is on the group or on ALL its members.
    await same('the tag on both members, not on the group', of(60), form, [], PAIR.map(row => ({ ...row, tagIds: [TRIP] })));
    await same('the tag on the group and on one member', of(60), form, [TRIP], [{ ...PAIR[0], tagIds: [TRIP] }, PAIR[1]]);
    await same('all of it came back', of(0), form, [TRIP], [bought(12, 90), bought(14, -90)]);
    await same('two purchases', of(120), form, [TRIP], [bought(12, 90), bought(14, 30)]);
    await same('a member has a tag that is no goal', of(60), form, [TRIP], [bought(12, 90, [7099]), bought(14, -30)]);
  }
  // Income in the group is no purchase and no return. As rows only the purchase takes the tag: 1500 + 25 - 200 and 1500 + 25 - 120.
  const income = [bought(12, 90), bought(14, -25, [], { category: 'Payroll', payee: 'Invented aunt' })];
  await same('income in the group', of(90, 0, 1325, 1405), 'rows', [TRIP], income);
  // The purchase has the tag itself as well: the row beside it that is no purchase changes nothing (it once blanked the goal, comment 8103438867).
  const own = { ...income[0], tagIds: [TRIP] };
  await same('income beside a purchase with its own tag', of(90, 0, 1325, 1405), 'rows', [TRIP], [own, income[1]]);
  await same('groceries without a tag in a tagged group', of(90 + 27), 'rows', [TRIP], [own, bought(14, 27, [], { category: 'Groceries', payee: 'Invented grocer' })]);
  // Not settled by a recorded rule, or in doubt: read as before.
  await same('income in the group', unknown(65, 1300, 1315), 'line', [TRIP], income);
  await same('more came back than was bought', of(0, 90, 1290, 1290), 'rows', [TRIP], [bought(12, 90), bought(14, -100)]);
  await same('one member has the other goal', unknown(120, 1260, 1260), 'line', [TRIP], [bought(12, 90), bought(14, 30, [GIFTS])]);
  await same('one member has the other goal', of(0, 90, 1290, 1290), 'rows', [TRIP], [bought(12, 90), bought(14, 30, [GIFTS])]);
  await same('two goals on the group', of(0, 120, 1260, 1260), 'rows', [TRIP, GIFTS], [bought(12, 90), bought(14, 30)]);
  await same('a listed member is missing', of(0, 90, 1290, 1290), 'rows', [TRIP], PAIR,
    { change(line) { line.children.push({ ...line.children[0], id: GROUP + 9 }); } });
  await same("the members' tags were not sent", unknown(60, 1300, 1320), 'line', [TRIP], PAIR,
    { change(line) { line.children = line.children.map(({ tag_ids, ...row }) => row); } });
  await same('no tag', of(0, 60, 1300, 1320), 'line', [], PAIR);
  await same('the tag on one member only', of(0, 60, 1300, 1320), 'line', [], [{ ...PAIR[0], tagIds: [TRIP] }, PAIR[1]]);
  await same('the tag on one member only: its own row alone', of(90), 'rows', [], [{ ...PAIR[0], tagIds: [TRIP] }, PAIR[1]]);
  assert.deepEqual(failed, []);

  // What the server keeps of a reading gives the same page after a restart, and it keeps no more of a member than its ids.
  const input = reading(20, 'line', [TRIP], PAIR), { payload } = input;
  const kept = Memory.sourceInputs({ ...payload, provider: 'lunchmoney', accounts: [],
    transactionWindow: { ...payload.transactionWindow, truncated: false }, pendingCoverage: { ...payload.pendingCoverage, truncated: false } });
  assert.deepEqual(Object.keys(kept.transactions.find(row => row.id === GROUP).children[0]).sort(),
    ['category_id', 'group_parent_id', 'id', 'manual_account_id', 'plaid_account_id', 'tag_ids']);
  assert.deepEqual(Live.fromObservation({ ...input, payload: { ...payload, transactions: kept.transactions } }).data, Live.fromObservation(input).data);
  console.log(checks + 2 + ' checks passed');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
