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
  return { savings: view.stackSummary.savings, dated: view.stackSummary.savingsAtBalance, text: page.blockHtml('cards'),
    cash: page.document.__root.querySelector('#stack-budget-today-evidence').querySelector('[data-stack-operating-cash]').innerHTML,
    details: page.sandbox.StackSheet.html(ctx, 'savings:commitment:trip') };
}

async function proveSavingsBalanceCutoff() {
  const old = await read('2026-10-10', 960);
  assert.match(old.details, /<dt>Spent<\/dt>[^]*?\$420/, 'the independently proved spend stays visible');
  assert.equal(old.savings.totals.unallocated, 0, 'cash already spent is not unallocated');
  assert.equal(old.savings.items.find(row => row.id === 'commitment:tools').saved, 360,
    'a later goal does not draw on a pre-debit balance');
  for (const tagged of [true, false]) {
    for (const stock of [960, 540]) {
      const sameDay = await read('2026-10-12', stock, 'savings', tagged);
      assert.equal(sameDay.savings.totals.balance, stock, 'keep the same-day bank reading, whatever it includes');
      assert.equal(sameDay.savings.totals.unallocated, null, 'unknown inclusion must not publish leftover cash');
      const next = sameDay.savings.items.find(row => row.id === 'commitment:tools');
      assert.equal(next.saved, null, 'no next-goal share until same-day withdrawal order is known');
      if (tagged) assert.match(sameDay.details, /<dt>Spent<\/dt>[^]*?\$420/, 'the linked purchase is still proved');
      const badge = sameDay.text.match(/data-stack-sheet="savings:commitment:tools"[\s\S]*?<\/li>/)?.[0];
      assert.ok(badge, 'the next goal remains on Savings');
      assert.doesNotMatch(badge, /sc-badge/, 'the next goal cannot claim it is funded');
      if (tagged) {
        const first = sameDay.text.match(/data-stack-sheet="savings:commitment:trip"[\s\S]*?<\/li>/)[0];
        // Worst case: the balance excludes the 420 withdrawal. The
        // remaining 180 claim fits in 960 - 420, but not in 540 - 420.
        assert.equal(first.includes('data-saved-funding'), stock !== 960);
        if (stock === 960) assert.match(first, /Funded[\s\S]*\$420 spent of \$600/);
        else {
          assert.match(first, /Funded at last balance[\s\S]*\$420 spent of \$600/);
          assert.doesNotMatch(first, /✓|>Funded</, 'no confirmation without support under either order');
        }
      }
      assert.ok(sameDay.dated, 'the bank balance can explain the dated allocation independently');
      assert.match(sameDay.text, /Reported balances|Balance · Oct 12/);
      assert.equal(sameDay.dated.totals.unallocated, null);
      assert.match(sameDay.cash, /Cash until payday[\s\S]*Unknown[\s\S]*balance includes it yet/);
      assert.doesNotMatch(sameDay.text, /Unallocated/);
      assert.match(sameDay.details, /From bank balance/);
      assert.match(badge, /\$600/, 'a known goal remains readable');
      assert.ok(sameDay.savings.totals.reasons.includes('savings-balance-withdrawal-order-unconfirmed'));
    }
  }
  const sameDayOutside = await read('2026-10-12', 960, 'chequing-a');
  assert.equal(sameDayOutside.savings.totals.unallocated, 180,
    'a same-day debit from Bills does not make Savings stock ambiguous');
  const categoryLinked = await read('2026-10-10', 960, 'savings', false);
  assert.equal(categoryLinked.savings.totals.unallocated, 0, 'a proved category-linked debit is not still available');
  assert.equal(categoryLinked.savings.items.find(row => row.id === 'commitment:tools').saved, 360,
    'the next goal cannot use cash the linked purchase already spent');
  const categoryIncluded = await read('2026-10-13', 540, 'savings', false);
  assert.equal(categoryIncluded.savings.items.find(row => row.id === 'commitment:tools').saved, 360,
    'a later bank reading already includes the withdrawal');
  const after = await read('2026-10-13', 540);
  assert.equal(after.dated, undefined, 'a later balance no longer needs the dated fallback');
  assert.equal(after.savings.totals.balance, 540, 'the newer reading is unchanged');
  assert.equal(after.savings.items.find(row => row.id === 'commitment:tools').saved, 360,
    'the debit already included in the bank reading is never deducted again');
  const outside = await read('2026-10-10', 960, 'chequing-a');
  assert.equal(outside.savings.totals.balance, 960, 'the same tagged debit outside Savings does not hold its bank reading');
}
module.exports = { proveSavingsBalanceCutoff };
if (require.main === module) proveSavingsBalanceCutoff().catch(error => { console.error(error); process.exitCode = 1; });
