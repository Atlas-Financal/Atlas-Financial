'use strict';
/* One Spent figure for a goal: on its row, on its sheet and in the assistant (#2527). Invented goal only, through the real page and packet.
 * A purchase tied to a goal by its category, with no goal tag, was in the sheet's Spent and in what Forecast says is left of the goal, but
 * not in the row's Spent nor in the assistant's. By hand for a goal of 600: 90 tagged + 30 by category = 120 spent, 600 - 120 = 480 left.
 * `node test/test-goal-spent-one-figure.js` */
const assert = require('node:assert/strict');
const test = require('node:test');
const Forecast = require('../public/forecast');
const H = require('./acceptance/harness');
const Packet = require('../scripts/assistant-packet');
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');

const CATEGORY = 106, TAG = 7711, TRIP = 'commitment:trip', YEARLY = 'yearly-bill:annual';
async function world({ goal = 600, tagged = 90, category = 30, pending = false, key = TRIP, edit = () => {} } = {}) {
  const w = H.baseWorld();
  w.savingsPool = {};
  w.accounts.find(row => row.id === 'savings').value = 700;
  w.commitments = [{ id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: goal, confidence: 'confirmed', sinkingFund: true }];
  w.bills = [...w.bills, { id: 'annual', label: 'Invented annual premium', amount: 120, frequency: 'yearly', month: 10, day: 25,
    firstDue: '2026-10-25', payingAccount: 'chequing-a', jointCash: false, confidence: 'confirmed' }];
  w.tags = [{ id: TAG, name: 'Invented tag' }];
  const link = { goalRef: key === TRIP ? { kind: 'commitment', id: 'trip' } : { kind: 'yearly-bill', id: 'annual' },
    occurrenceDate: key === TRIP ? '2026-11-20' : '2026-10-25', effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' };
  w.links = [{ categoryId: CATEGORY, ...link }, { tagId: TAG, ...link }];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ...(tagged ? [H.lm({ date: '2026-10-12', amount: tagged, category: 'Trip', account: 'savings', payee: 'Invented airline', tagIds: [TAG] })] : []),
    ...(category ? [H.lm({ date: '2026-10-12', amount: category, category: 'Trip', account: 'chequing-a', payee: 'Invented hotel', pending })] : [])];
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  // Both readers get the same publication, edited the same way.
  const recommend = Forecast.recommend;
  Forecast.recommend = (...args) => {
    const advice = recommend.apply(Forecast, args);
    edit(advice.payPeriodViews.find(view => view.timelineRole === 'current').stackSummary.savings.details.find(row => row.key === key));
    return advice;
  };
  try {
    const page = await loadStackPage({ data: structuredClone(data), Forecast });
    assert.equal(page.status(), 'rendered');
    const packet = Packet.buildPacket({ data: structuredClone(data), periods: null, env: {}, questionsMarkdown: '' });
    const rowOf = () => page.blockHtml('cards').split('</li>').map(row => stripMarkup(row.slice(row.lastIndexOf('<li'))))
      .find(row => row.startsWith(key === TRIP ? 'Invented trip' : 'Invented annual premium'));
    const terms = new Map([...page.sandbox.StackSheet.html(page.context(), 'savings:' + key).matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)]
      .map(([, label, cell]) => [label, stripMarkup(cell)]));
    const item = packet.forecast.savingsItems.items.find(row => row.id === key);
    const views = page.context().recommendation.payPeriodViews, next = views.find(view => view.timelineRole === 'next');
    const row = rowOf();
    page.selectPeriod(next.start);
    return { row, nextRow: rowOf(), sheet: terms, spent: item.spent, remaining: item.remaining.amount,
      surplus: views.find(view => view.timelineRole === 'current').stackSummary.surplus.amount };
  } finally { Forecast.recommend = recommend; }
}

test('90 tagged and 30 by category: 120 on the row, the sheet and in the assistant, and 600 - 120 = 480 left', async () => {
  const got = await world();
  assert.equal(got.row, 'Invented trip ✓ Funded $120 spent of $600');
  assert.equal(got.nextRow, 'Invented trip ✓ Funded $120 spent of $600', 'the next period shows the same goal');
  assert.deepEqual([got.sheet.get('Goal'), got.sheet.get('Spent'), got.sheet.get('Remaining')], ['$600', '$120', '$480']);
  assert.deepEqual([got.spent, got.remaining], [{ status: 'known', amount: 120 }, 480]);
  assert.equal(got.surplus, 1000, 'income 1,400 less the 400 Budget, which holds the 30');
});

test('cents add up to the cent: 90.10 + 30.20 = 120.30', async () => {
  const got = await world({ tagged: 90.1, category: 30.2 });
  assert.deepEqual([got.row, got.sheet.get('Spent'), got.spent.amount], ['Invented trip ✓ Funded $120.30 spent of $600', '$120.30', 120.3]);
});

test('over the goal: 100 tagged and 30 by category on a goal of 100', async () => {
  const got = await world({ goal: 100, tagged: 100 });
  assert.equal(got.row, 'Invented trip Over goal $130 spent of $100', 'the row says what its sheet says');
  assert.deepEqual([got.sheet.get('Spent'), got.spent.amount], ['$130', 130]);
});

test('by category only: 30 everywhere', async () => {
  const got = await world({ tagged: 0 });
  assert.deepEqual([got.row, got.sheet.get('Spent'), got.spent], ['Invented trip ✓ Funded $30 spent of $600', '$30', { status: 'known', amount: 30 }]);
});

test('nothing changes with tags alone, or while the category purchase is pending', async () => {
  for (const options of [{ category: 0 }, { pending: true }]) {
    const got = await world(options);
    assert.deepEqual([got.row, got.sheet.get('Spent'), got.spent.amount], ['Invented trip ✓ Funded $90 spent of $600', '$90', 90]);
  }
});

test('a tally Forecast withholds stays withheld on all three', async () => {
  const got = await world({ edit: detail => { detail.commitmentCost = { ...detail.commitmentCost, taggedSpend: { status: 'withheld', amount: null } }; } });
  assert.doesNotMatch(got.row, /spent/);
  assert.deepEqual([got.sheet.get('Spent'), got.spent], ['—', { status: 'withheld', amount: null }]);
});

test('a yearly bill\'s tally still stays out of the assistant', async () => {
  for (const tagged of [60, 0]) {
    const got = await world({ key: YEARLY, tagged });
    assert.deepEqual(got.spent, { status: 'unpublished', amount: null });
    assert.match(got.row, new RegExp('\\$' + tagged + ' spent of \\$120$'));
    assert.equal(got.sheet.get('Spent'), '$' + tagged);
  }
});
