'use strict';

const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');

async function read(balanceDate, cash, account = 'savings', tagged = true) {
  const w = H.baseWorld('2026-10-14');
  w.savingsPool = {};
  const reserve = w.accounts.find(row => row.id === 'savings');
  reserve.value = cash;
  reserve.balanceDate = balanceDate;
  w.accounts.find(row => row.id === 'savings-dont-touch').value = 0;
  w.commitments = [
    { id: 'trip', label: 'Invented trip', date: '2026-10-17', amount: 600, confidence: 'confirmed', sinkingFund: true },
    { id: 'tools', label: 'Invented tools', date: '2026-10-20', amount: 600, confidence: 'confirmed', sinkingFund: true },
  ];
  w.links = [{ ...(tagged ? { tagId: 201 } : { categoryId: 106 }), goalRef: { kind: 'commitment', id: 'trip' }, occurrenceDate: '2026-10-17',
    effectiveFrom: '2026-09-18', effectiveThrough: '2026-12-04' }];
  w.tags = [{ id: 201, name: 'Invented trip' }];
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-12', amount: 420, category: 'Trip', account, payee: 'Invented purchase', tagIds: tagged ? [201] : [] }),
  ];
  H.productionOpening(w);
  H.resetCaptures();
  const { data, error } = H.dataOf(w);
  assert.ifError(error);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  return { savings: view.stackSummary.savings, text: page.blockHtml('cards'),
    details: page.sandbox.StackSheet.html(ctx, 'savings:commitment:trip') };
}

async function proveSavingsBalanceCutoff() {
  const old = await read('2026-10-10', 960);
  assert.match(old.details, /<dt>Spent<\/dt>[^]*?\$420/, 'the independently proved spend stays visible');
  assert.equal(old.savings.totals.unallocated, 0, 'cash already spent is not unallocated');
  assert.equal(old.savings.items.find(row => row.id === 'commitment:tools').saved, 360,
    'a later goal does not draw on a pre-debit balance');
  const categoryLinked = await read('2026-10-10', 960, 'savings', false);
  assert.equal(categoryLinked.savings.totals.unallocated, 0, 'a proved category-linked debit is not still available');
  assert.equal(categoryLinked.savings.items.find(row => row.id === 'commitment:tools').saved, 360,
    'the next goal cannot use cash the linked purchase already spent');
  const categoryIncluded = await read('2026-10-13', 540, 'savings', false);
  assert.equal(categoryIncluded.savings.items.find(row => row.id === 'commitment:tools').saved, 360,
    'a later bank reading already includes the withdrawal');
  const after = await read('2026-10-13', 540);
  assert.equal(after.savings.totals.balance, 540, 'the newer reading is unchanged');
  assert.equal(after.savings.items.find(row => row.id === 'commitment:tools').saved, 360,
    'the debit already included in the bank reading is never deducted again');
  const outside = await read('2026-10-10', 960, 'chequing-a');
  assert.equal(outside.savings.totals.balance, 960, 'the same tagged debit outside Savings does not hold its bank reading');
}
module.exports = { proveSavingsBalanceCutoff };
if (require.main === module) proveSavingsBalanceCutoff().catch(error => { console.error(error); process.exitCode = 1; });
