'use strict';
/* A withdrawal from Savings dated on the day of the bank's Savings balance: the balance may or may not include it yet.
 * The balance is poured into the goals twice, nearest due date first: with that day's withdrawals still to leave, and with
 * them already gone. A saved amount is shown when both pours give it, zero included; it is blank only where they differ.
 * What a goal needs is the same either way, so it always shows, and so does its total (Amendment 3.1: uncertainty stays local).
 * Nothing here releases money or gives a badge. Every figure is worked by hand; invented data only.
 * `node test/test-savings-two-pours.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');
const { loadStackPage } = require('./lib/budget-page-harness');

const DAY = '2026-10-14', DUE = ['2026-10-17', '2026-10-20', '2026-10-24', '2026-10-27', '2026-10-30', '2026-11-05', '2026-11-12'];
const withdrawal = (amount, more) => ({ date: DAY, amount, category: 'Groceries', account: 'savings', payee: 'Invented withdrawal', ...more });
// `spent`: tagged purchases of goal 1 on an earlier day, from Bills. `change`: a change to the read document.
function read({ balance, goals, rows = [], spent = 0, asOf = DAY, change }) {
  const w = H.baseWorld(asOf);
  w.savingsPool = {};
  w.accounts.find(row => row.id === 'savings').value = balance;
  w.accounts.find(row => row.id === 'savings-dont-touch').value = 0;
  w.commitments = goals.map((amount, i) => ({ id: 'g' + (i + 1), label: 'Invented goal ' + (i + 1), date: DUE[i], amount, confidence: 'confirmed', sinkingFund: true }));
  w.tags = goals.map((_, i) => ({ id: 201 + i, name: 'Invented goal ' + (i + 1) }));
  w.links = goals.map((_, i) => ({ tagId: 201 + i, goalRef: { kind: 'commitment', id: 'g' + (i + 1) }, occurrenceDate: DUE[i],
    effectiveFrom: '2026-09-18', effectiveThrough: '2026-12-04' }));
  w.transactions = [{ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' },
    ...(spent ? [{ date: '2026-10-10', amount: spent, category: 'Trip', account: 'chequing-a', payee: 'Invented shop', tagIds: [201] }] : []), ...rows].map(H.lm);
  H.productionOpening(w);
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  if (change) change(data);
  return data;
}
async function page(world) {
  const shown = await loadStackPage({ data: read(world) });
  assert.equal(shown.status(), 'rendered');
  const views = shown.context().recommendation.payPeriodViews;
  return Object.fromEntries(['current', 'next'].map(role => {
    const view = views.find(v => v.timelineRole === role), savings = view.stackSummary.savingsAtBalance || view.stackSummary.savings;
    assert.ok(shown.selectPeriod(view.start) !== false);
    const card = shown.blockHtml('cards').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    return [role, { view, dated: !!view.stackSummary.savingsAtBalance, saved: Array.from(savings.items, i => i.saved), needed: Array.from(savings.items, i => i.needed),
      trust: Array.from(savings.items, i => i.trust), totals: savings.totals, details: Array.from(savings.details || []), card,
      sheet: String(shown.sandbox.StackSheet.html(shown.context(), 'savings:commitment:g3')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') }];
  }));
}
const heads = t => [t.balance, t.saved, t.needed, t.goal, t.stillToFund, t.unallocated];
const GOALS = [3000, 700, 3100, 3600, 800]; // 11,200 in all

test('only the goal whose share depends on the order is blank, and it keeps what it needs', async () => {
  // Still to leave: 5,000 - 400 = 4,600 = 3,000 + 700 + 900. Already gone: 5,000 = 3,000 + 700 + 1,300. The last two get 0 both ways.
  const both = await page({ balance: 5000, goals: GOALS, rows: [withdrawal(400)] });
  for (const p of [both.current, both.next]) {
    assert.equal(p.dated, true);
    assert.deepEqual(p.saved, [3000, 700, null, 0, 0]);
    assert.deepEqual(p.needed, GOALS);
    assert.deepEqual(p.trust, ['estimated', 'estimated', 'unavailable', 'estimated', 'estimated']);
    // 4,600 or 5,000 is saved, so 6,600 or 6,200 is still to fund: both blank, never one of the two.
    assert.deepEqual(heads(p.totals), [5000, null, 11200, 11200, null, null]);
    assert.equal(p.totals.fundedGross, null);
    assert.match(p.card, /\$5,000 \/ \$11,200/);
    assert.match(p.card, /Invented goal 3 Due Oct 24, 2026 Goal \$3,100 Invented goal 4 Due Oct 27, 2026 \$0 of \$3,600 Invented goal 5 Due Oct 30, 2026 \$0 of \$800/);
    assert.doesNotMatch(p.card, /Unallocated/);
  }
  assert.match(both.current.sheet, /Goal \$3,100 Funded —/);
});

test('a badge stays with the goals covered in full both ways', async () => {
  const { current } = await page({ balance: 5000, goals: GOALS, rows: [withdrawal(400)] });
  assert.deepEqual(current.details.filter(d => d.fundedEitherOrder).map(d => d.key), ['commitment:g1', 'commitment:g2']);
  assert.deepEqual(current.details.map(d => d.fundingBasis ? d.fundingBasis.funded : null), [true, true, null, false, false]);
  assert.equal(current.card.match(/Funded/g).length, 2);
});

test('with no withdrawal that day every goal shows its share', async () => {
  const { current, next } = await page({ balance: 5000, goals: GOALS });
  for (const p of [current, next]) {
    assert.equal(p.dated, false);
    assert.deepEqual(p.saved, [3000, 700, 1300, 0, 0]);
    assert.deepEqual(heads(p.totals), [5000, 5000, 11200, 11200, 6200, 0]);
  }
});

test('goals covered both ways add up, and what is left over is not promised', async () => {
  // 4,600 or 5,000 covers 3,000 + 700 = 3,700. 900 is left at the least and 1,300 at the most: no figure and no line.
  const { current, next } = await page({ balance: 5000, goals: GOALS.slice(0, 2), rows: [withdrawal(400)] });
  for (const p of [current, next]) {
    assert.deepEqual(p.saved, [3000, 700]);
    assert.deepEqual(heads(p.totals), [5000, 3700, 3700, 3700, 0, null]);
    assert.doesNotMatch(p.card, /Unallocated/);
  }
});

test('one goal over its amount, two covered, the fourth partly: tagged, untagged, or two withdrawals', async () => {
  const goals = [400, 500, 400, 1500, 600, 300, 200], tagged = { tagIds: [201], category: 'Trip' };
  // Goal 1: 380 + 100 = 480 spent of 400, so it needs nothing. 2,000 or 1,900 less 500 and 400 leaves goal 4 1,100 or 1,000.
  for (const rows of [[withdrawal(100, tagged)], [withdrawal(60, tagged), withdrawal(40, { ...tagged, payee: 'Invented second withdrawal' })]]) {
    const { current } = await page({ balance: 2000, goals, spent: 380, rows });
    assert.deepEqual(current.saved, [0, 500, 400, null, 0, 0, 0]);
    assert.deepEqual(current.needed, [0, 500, 400, 1500, 600, 300, 200]);
    assert.deepEqual(heads(current.totals), [2000, null, 3500, 3900, null, null]);
    assert.match(current.card, /Over goal \$480 spent of \$400/);
  }
  // Untagged, goal 1 still needs 20 of its 400: goal 4 gets 1,080 or 980.
  const { current } = await page({ balance: 2000, goals, spent: 380, rows: [withdrawal(100)] });
  assert.deepEqual(current.saved, [20, 500, 400, null, 0, 0, 0]);
  assert.equal(current.totals.needed, 3520);
});

test('two goals can depend on the order', async () => {
  // Still to leave: 4,000 - 1,000 = 3,000, all for goal 1. Already gone: 4,000 = 3,000 + 700 + 300.
  const { current } = await page({ balance: 4000, goals: GOALS, rows: [withdrawal(1000)] });
  assert.deepEqual(current.saved, [3000, null, null, 0, 0]);
  assert.deepEqual(current.needed, GOALS);
});

test('when the size of that day\'s withdrawals is not proven, no share is shown, and every need is', async () => {
  const { current } = await page({ balance: 5000, goals: GOALS, rows: [withdrawal(400)],
    // A movement in another Savings account, one the balance does not cover.
    change: data => {
      const rows = data.liveOverlay.currentPeriodActuals.transactions, moved = rows.find(row => row.atlasAccountId === 'savings');
      rows.push({ ...moved, id: 'invented-other', coverageRef: 'invented-other', atlasAccountId: 'savings-other', date: '2026-10-12' });
    } });
  assert.deepEqual(current.saved, [null, null, null, null, null]);
  assert.deepEqual(current.needed, GOALS);
  assert.deepEqual(heads(current.totals), [5000, null, 11200, 11200, null, null]);
});

test('the money other figures use stays withheld that day', async () => {
  const { current } = await page({ balance: 5000, goals: GOALS, rows: [withdrawal(400)] });
  const { savings, surplus } = current.view.stackSummary;
  assert.deepEqual(Array.from(savings.items, i => i.saved), [null, null, null, null, null]);
  assert.deepEqual([savings.totals.saved, savings.totals.needed, savings.totals.unallocated], [null, null, null]);
  assert.equal(surplus.amount, 1000); // 1,400 - 400 budgeted; the 400 withdrawn is inside the Budget.
});
