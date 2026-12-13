'use strict';
// The savings refund world (invented) and the gate case that proves it.
// The old Budget page's printed Saved row, which this case used to read directly, was deleted with that page (C1 S7);
// the same figures are now read where they are published: Forecast's savings funding publication.
// test/test-savings-dated-balance-item-liability.js asserts the same worlds with the same expected figures.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');

const TAG = 7711;
function nativeRefundGroup(children, id = 'invented-refund-group') {
  for (const row of children) row.group_parent_id = id;
  return H.lm({ id, date: children.at(-1).date,
    amount: children.reduce((sum, row) => sum + Number(row.amount), 0), account: 'savings',
    raw: { plaid_account_id: children[0].plaid_account_id, account_id: children[0].account_id,
      is_group_parent: true, children: children.map(row => ({ id: row.id,
        plaid_account_id: row.plaid_account_id, account_id: row.account_id })) } });
}

function grouped(rows) {
  return [...rows, nativeRefundGroup(rows)];
}

function refundWorld(state) {
  const w = H.baseWorld();
  const reserve = w.accounts.find(a => a.id === 'savings');
  reserve.value = 1000;
  reserve.balanceDate = '2026-10-10';
  w.savingsPool = {};
  w.commitments = [
    { id: 'trip', label: 'Invented trip', date: '2026-11-20', amount: 500, confidence: 'confirmed', sinkingFund: false },
    { id: 'gift', label: 'Invented gift', date: '2026-12-10', amount: 600, confidence: 'confirmed', sinkingFund: true },
  ];
  w.links = [{ categoryId: 106, goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-11-20',
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }];
  w.tags = [{ id: TAG, name: 'Invented trip tag' }];
  const { categoryId, ...tagLink } = w.links[0];
  w.links.push({ ...tagLink, tagId: TAG });
  const linked = { category: 'Trip', account: 'savings', payee: 'Invented store', tagIds: [TAG] };
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a' }),
    H.lm({ ...linked, date: '2026-10-12', amount: 500 }),
  ];
  if (state !== 'absent') {
    const refund = H.lm({ ...linked, date: '2026-10-13', amount: -200, pending: state === 'pending' });
    if (state === 'unknown') delete refund.is_pending;
    w.transactions.push(refund);
    if (state === 'posted-untagged') delete refund.tag_ids;
    if (['posted', 'posted-untagged'].includes(state)) w.transactions.push(nativeRefundGroup(w.transactions.slice(1)));
  }
  return w;
}

// The first refund exceeds its purchase. Even if none of that goal
// is paid, it needs at most 500. Test the next two claims against
// balances immediately above and below both funding boundaries.
async function proveIndependentGoals() {
  for (const [balance, gift, course] of [
    [1400, 600, 300], [1399.99, 600, null], [1300, 600, null], [1100, 600, null],
    [1099.99, null, null], [1099, null, null], [900, null, null], [500, null, null],
  ]) {
    H.resetCaptures();
    const w = refundWorld('absent');
    w.accounts.find(row => row.id === 'savings').value = balance;
    Object.assign(w.commitments[0], { sinkingFund: true, amount: 500 });
    w.commitments.push({ id: 'course', label: 'Invented course', date: '2026-12-20', amount: 300,
      confidence: 'confirmed', sinkingFund: true });
    const [income, purchase] = w.transactions;
    purchase.amount = 100;
    const excessive = { ...purchase, id: 934101, date: '2026-10-13', amount: -250 };
    w.transactions = [income, ...grouped([purchase, excessive])];
    const { data, error } = H.dataOf(w);
    assert.ifError(error);
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const advice = page.context().recommendation;
    const publication = advice.payPeriodViews.find(v => v.role === 'active').stackSummary.savings;
    assert.equal(advice.savingsFunding.backing.status, 'unavailable');
    assert.equal(publication.totals.balance, balance);
    for (const key of ['unallocated', 'saved', 'needed']) assert.equal(publication.totals[key], null);
    const item = id => publication.items.find(row => row.id === 'commitment:' + id);
    assert.equal(item('trip').saved, null);
    for (const [id, target, amount] of [['gift', 600, gift], ['course', 300, course]]) {
      const row = item(id);
      assert.equal(row.needed, target);
      assert.equal(row.saved, amount);
      const text = page.blockHtml('cards').split('Invented ' + id)[1].split('</li>')[0].replace(/<[^>]+>/g, '');
      assert.ok(text.includes(amount == null ? 'Goal $' + target : '$' + amount + ' of $' + target));
      if (amount == null) assert.doesNotMatch(text, /Funded|\$0\b/);
    }
  }
  // The cost bounds remaining need. It cannot bound a larger debit
  // that posted after the reading. Do not rely on a possible refund.
  for (const status of ['unknown', 'pending']) {
    H.resetCaptures();
    const stale = refundWorld(status);
    Object.assign(stale.commitments[0], { sinkingFund: true, amount: 500 });
    stale.accounts.find(row => row.id === 'savings').value = 1100;
    stale.transactions[1].amount = 700;
    stale.transactions[2].amount = -800;
    const observed = H.dataOf(stale);
    assert.ifError(observed.error);
    const shown = await loadStackPage({ data: observed.data });
    const savings = shown.context().recommendation.payPeriodViews.find(v => v.role === 'active').stackSummary.savings;
    // A pending refund is excluded. Where the debit is independently
    // settled there are exactly 400 left. Unknown posting stays held.
    assert.equal(savings.items.find(row => row.id === 'commitment:gift').saved, status === 'pending' ? 400 : null);
    assert.equal(savings.totals.unallocated, status === 'pending' ? 0 : null);
    assert.doesNotMatch(shown.blockHtml('cards'), /Invented gift[^]*?\$600[^<]*<i> of \$600/);
  }
  // A nominal cost with unknown confidence supplies no ceiling.
  H.resetCaptures();
  const unproved = refundWorld('absent');
  Object.assign(unproved.commitments[0], { sinkingFund: true, amount: 500, confidence: 'unknown' });
  unproved.accounts.find(row => row.id === 'savings').value = 1400;
  const result = H.dataOf(unproved);
  assert.ifError(result.error);
  const page = await loadStackPage({ data: result.data });
  const active = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
  const held = active.stackSummary.savings;
  assert.equal(held.items.find(row => row.id === 'commitment:gift').saved, null);
  assert.equal(held.totals.unallocated, null);
  H.resetCaptures();
}

async function proveSavingsRefundPosting() {
  await proveIndependentGoals();
  // A dated 1,000 less a later 500 purchase leaves 500. After the 200 refund
  // settles, 700 is available, limited to the separate goal's 600 target.
  for (const [state, saved] of [['absent', 500], ['pending', 500], ['unlinked', 500], ['posted', 600], ['posted-untagged', 600]]) {
    const { data, error } = H.dataOf(refundWorld(state));
    assert.equal(error, null);
    const asOf = F.budgetAsOf(data);
    const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
    const publication = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice });
    const gift = publication.rows.find(row => row.key === 'commitment:gift');
    assert.ok(gift, state + ': Forecast publishes the separate goal');
    assert.equal(gift.saved, saved, state + ': Saved, as published');
  }

  // A fully refunded item can know Spent is zero while its earlier opening
  // is still unknown. The card should not discard the sheet's proved zero.
  {
    const w = refundWorld('posted');
    w.commitments[0].sinkingFund = true;
    w.commitments[0].amount = 650;
    const [income, purchase, refund] = w.transactions;
    refund.amount = -500;
    w.transactions = [income, ...grouped([purchase, refund])];
    const { data, error } = H.dataOf(w);
    assert.ifError(error);
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const sheet = page.sandbox.StackSheet.html(page.context(), 'savings:commitment:trip');
    const row = page.blockHtml('cards').match(/<li[^>]*data-stack-sheet="savings:commitment:trip"[\s\S]*?<\/li>/)?.[0];
    assert.match(sheet, />Spent<\/dt><dd[^>]*>\$0<\/dd>/, 'the published zero is not unknown');
    assert.match(row, /\$0 spent/, 'the card and detail both show the proved zero');
  }

  // The served Stack uses the actual observer's group IDs and the actual
  // Savings card. With a fixed dated stock, the separately tagged unlinked
  // refund must not reopen need or raise Funded. The native group does both.
  for (const [state, funded, spent] of [['absent', 150, 500], ['unlinked', 150, 500], ['posted', 350, 300], ['posted-untagged', 350, 300]]) {
    const w = refundWorld(state);
    w.commitments[0].sinkingFund = true;
    w.commitments[0].amount = 650;
    const { data, error } = H.dataOf(w);
    assert.ifError(error);
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const current = page.context().recommendation.payPeriodViews.find(view => view.timelineRole === 'current');
    const savings = current.stackSummary.savings;
    const key = 'commitment:trip';
    const row = savings.items.find(item => item.id === key);
    assert.equal(row.saved, funded, state + ': Funded is not increased by an unlinked refund');
    assert.equal(savings.details.find(item => item.key === key).commitmentCost.taggedSpend.amount,
      spent, state + ': only the grouped refund reduces item spend');
    const card = page.blockHtml('cards');
    const item = card.match(/<li[^>]*data-stack-sheet="savings:commitment:trip"[\s\S]*?<\/li>/)?.[0];
    // The share is the whole claim (goal less Spent), so Forecast's published flag badges the row: Funded, with Spent of the Goal beneath
    // (the same Spent the sheet prints). The sheet still shows the current Funded share, which the unlinked refund does not raise.
    const sheetText = page.sandbox.StackSheet.html(page.context(), 'savings:commitment:trip');
    assert.ok(sheetText.includes('$' + spent) && sheetText.includes('$' + funded), state + ': the opened sheet displays the Spent and the Funded');
    assert.ok(item && /sc-badge/.test(item) && item.includes('$' + spent + ' spent of $650'),
      state + ': the badge row reads the sheet\'s Spent of the Goal: ' + item);
  }
}

module.exports = { refundWorld, nativeRefundGroup, grouped, proveSavingsRefundPosting };

if (require.main === module) proveSavingsRefundPosting().catch(error => {
  console.error(error); process.exitCode = 1;
});
