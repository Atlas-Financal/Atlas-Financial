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

async function proveSavingsRefundPosting() {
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
    assert.ok(row && !/spent/.test(row), 'the card row is one format, funded of goal; the proved zero is in the sheet (above)');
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
    // Savings blitz S2: the row is one format, funded of goal, with no spent line; Spent is in the opened sheet. The row prints no
    // saved figure the sheet calls unknown (the sheet's Funded is a dash on this single reading).
    const sheetText = page.sandbox.StackSheet.html(page.context(), 'savings:commitment:trip');
    assert.ok(sheetText.includes('$' + spent), state + ': the opened sheet displays the Spent');
    // Funded is the current share on the row and the sheet alike (Dot #2307 7566070356), so the row prints it and no spent line.
    assert.ok(item && !/spent/.test(item) && item.includes('$' + funded) && sheetText.includes('$' + funded),
      state + ': the row prints the current share the sheet shows, and no spent line');
  }
}

module.exports = { refundWorld, nativeRefundGroup, grouped, proveSavingsRefundPosting };

if (require.main === module) proveSavingsRefundPosting().catch(error => {
  console.error(error); process.exitCode = 1;
});
