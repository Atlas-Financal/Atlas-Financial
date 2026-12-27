'use strict';
/* #2527: a savings goal has one Spent figure, on its row, on its sheet and from the assistant, and what it still needs follows from it.
 * OD-062: only a purchase with the goal's own tag counts for the goal. One that is only filed under the goal's category is ordinary
 * spending in the Budget, so it never lowers what the goal still needs and never makes a later goal look better funded.
 *
 * Invented household: pay 1,000 on Oct 9 and 500 on Oct 13, Budget 200, groceries of 120 on Oct 10. Savings held 800: a trip of 600 is due
 * first, gifts of 400 get what is left. Pay period Oct 9 to 22, read on Oct 20 (running) and Oct 26 (finished), saved on Oct 23. By hand:
 *   trip    Remaining = 600 - Spent, and Spent = its tagged purchases
 *   gifts   Funded = 800 - what left Savings - Remaining of the trip
 *   Surplus running = 1,500 - the larger of 200 and all ordinary spending; finished and saved = 1,500 - all ordinary spending
 * `node test/test-savings-one-spent.js` */
const assert = require('node:assert/strict');
const { observation, buy } = require('./test-one-doubtful-card-payment');
const { loadStackPage } = require('./lib/budget-page-harness'), { walk } = require('./lib/served-visibility');
const { nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');
const Live = require('../scripts/live-plan'), Packet = require('../scripts/assistant-packet');
const History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');

const START = '2026-10-09', TRIP = 7001, GIFTS = 7002, SHOP = 'Invented shop', CHEQUING = 'chequing-a', CARD = 'travelvisa', SAVINGS = 'savings';
const GOALS = [['trip', TRIP, 600, '2026-11-20'], ['gifts', GIFTS, 400, '2026-12-10']];
const row = (day, amount, account, more) => [{ day, account, amount, category: 'Trip', payee: SHOP, ...more }];
const tagged = (day, amount, account = SAVINGS, more) => row(day, amount, account, { tagIds: [TRIP], ...more });
const untagged = (day, amount, account = CHEQUING, more) => row(day, amount, account, more);

// [name, rows, Spent, Remaining, gifts, Surplus running, Surplus finished and saved, options]
const CASES = [
  ['the issue: 90 tagged, 30 untagged', [tagged(12, 90), untagged(12, 30)], 90, 510, 200, 1300, 1350],
  ['30 untagged alone', [untagged(12, 30)], 0, 600, 200, 1300, 1350],
  ['the trip is paid, and 30 untagged', [tagged(12, 600), untagged(12, 30)], 600, 0, 200, 1300, 1350],
  ['90 tagged, 150 untagged: more than the Budget has left', [tagged(12, 90), untagged(12, 150)], 90, 510, 200, 1230, 1230],
  ['right before: both tagged, 90 and 30', [tagged(12, 90), tagged(12, 30)], 120, 480, 200, 1300, 1380],
  ['cents: 90.10 tagged, 30.25 untagged', [tagged(12, 90.1), untagged(12, 30.25)], 90.1, 509.9, 200, 1300, 1349.75],
  ['30 untagged on the card', [untagged(12, 30, CARD)], 0, 600, 200, 1300, 1350],
  // Read while the period runs only: the finished Surplus leaves the 30 that came back out, with and without this rule (reported on #2527).
  ['30 untagged, bought and brought back', [untagged(12, 30), untagged(14, -30)], 0, 600, 200, 1300],
  ['two equal untagged purchases of 30', [untagged(12, 30), untagged(12, 30)], 0, 600, 200, 1300, 1320],
  ['30 untagged, still pending while the period runs', [untagged(19, 30, CHEQUING, { pending: true })], 0, 600, 200, 1300],
  // 90 bought with the tag, 20 of it back in the same ledger group: the tag of the purchase proves both, 70.
  ['90 tagged and 20 back, one ledger group', [tagged(12, 90), tagged(14, -20)], 70, 530, 200, 1300, 1380, { group: true }],
  // Savings itself paid 30 and nobody tagged it: 800 - 30 is there, and the trip still needs its whole 600.
  ['30 untagged from Savings', [untagged(12, 30, SAVINGS)], 0, 600, 170, 1300, 1380],
  ['30 untagged from Savings, still pending', [untagged(19, 30, SAVINGS, { pending: true })], 0, 600, 170, 1300, undefined, { back: 30 }],
  // The category names both goals. An untagged purchase is neither goal's, so neither is in doubt.
  ['one category for two goals: 90 tagged, 30 untagged', [tagged(12, 90), untagged(12, 30)], 90, 510, 200, 1300, 1350, { shared: true }],
];

const edit = ({ group, shared, back = 0 } = {}) => w => {
  w.accounts.find(a => a.id === SAVINGS).value += back - 200; // the shared world starts at 1,000; a pending row is not in the bank's balance yet
  w.commitments = GOALS.map(([id, , amount, date]) => ({ id, label: 'Invented ' + id, date, amount, confidence: 'confirmed', sinkingFund: true }));
  w.tags = GOALS.map(([id, tag]) => ({ id: tag, name: 'Invented ' + id }));
  const link = ([id, , , date]) => ({ goalRef: { kind: 'commitment', id }, occurrenceDate: date, effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' });
  w.links = [...GOALS.map(goal => ({ tagId: goal[1], ...link(goal) })), ...GOALS.slice(0, shared ? 2 : 1).map(goal => ({ categoryId: 106, ...link(goal) }))];
  if (group) w.transactions.push(nativeRefundGroup(w.transactions.filter(tx => tx.payee === SHOP)));
};
const input = (today, rows, options) => observation(today, [buy(10, 120), ...rows], { minimum: 0, edit: edit(options) });
const money = text => { const m = /([−-]?)\$([\d,]+(?:\.\d+)?)/.exec(text || ''); return m ? (m[1] ? -1 : 1) * Number(m[2].replaceAll(',', '')) : null; };

async function read(today, rows, options) {
  const { data } = Live.fromObservation(input(today, rows, options));
  data.periodHistory = [];
  const page = await loadStackPage({ data }), sheet = id => page.sandbox.StackSheet.html(page.context(), 'savings:commitment:' + id) || '';
  const slot = (html, name) => money(walk((new RegExp('<dt[^>]*>' + name + '</dt><dd[^>]*>([\\s\\S]*?)</dd>').exec(html) || [])[1] || '').text);
  const line = walk((page.blockHtml('cards').match(/<li[^>]*data-stack-sheet="savings:commitment:trip"[\s\S]*?<\/li>/) || [])[0] || '').text;
  const said = Packet.buildPacket({ data, periods: null, env: {}, questionsMarkdown: '' }).forecast.savingsItems.items.find(item => item.id === 'commitment:trip');
  const trip = sheet('trip'), view = page.context().recommendation.payPeriodViews.find(v => v.start === START);
  return { row: money((/(\S+) spent of/.exec(line) || [])[1]), sheet: slot(trip, 'Spent'), left: slot(trip, 'Remaining'), assistant: said.spent?.amount ?? null,
    assistantLeft: said.remaining?.amount ?? null, gifts: slot(sheet('gifts'), 'Funded'), surplus: view.stackSummary.surplus.amount, text: walk(trip).text };
}

async function prove() {
  for (const [name, rows, spent, left, gifts, running, finished, options] of CASES) {
    const goal = { row: spent, sheet: spent, left, assistant: spent, assistantLeft: left };
    const { text, ...now } = await read(20, rows, options);
    assert.deepEqual(now, { ...goal, gifts, surplus: running }, name + ': running');
    assert.doesNotMatch(text, /tag|categor|not counted/i, name + ': no new note on the sheet');
    if (finished === undefined) continue;
    const { text: _, gifts: later, ...then } = await read(26, rows, options);
    assert.deepEqual(then, { ...goal, surplus: finished }, name + ': finished');
    const close = input(23, rows, options);
    const { publication } = Pg.project(History.captureClosing(close, { now: () => new Date(close.payload.fetchedAt) })).content;
    assert.equal(publication.closeStackSurplus.amount, finished, name + ': saved');
  }
  // The sheet lists what its Spent counts: the tagged purchase and not the other.
  const { text } = await read(20, [tagged(12, 90), untagged(12, 30, CHEQUING, { payee: 'Invented hotel' })]);
  assert.match(text, /Invented shop/);
  assert.doesNotMatch(text, /Invented hotel/, 'an ordinary purchase is not listed under the goal');
  console.log(`one Spent figure per goal: ${CASES.length} cases by hand on the row, the sheet, the assistant, Surplus and the save`);
}

module.exports = { prove };
if (require.main === module) prove().catch(error => { console.error(error); process.exitCode = 1; });
