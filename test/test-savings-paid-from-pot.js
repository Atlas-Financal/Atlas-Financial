'use strict';
const { grouped, nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');

// #1804 (owner name N1, #821 7263504039: "Yeah, it should be paid from the pot."): a
// purchase carrying an exact savings-item tag is paid from that item's pot.
// It shows on the item (its tally and list), and it lowers neither this
// pay period's Balance After Deductions nor the Stack surplus. Before this,
// both figures subtracted it as their own savings-item term, so a purchase
// the household funded by moving money from Savings into Bills looked as if
// this period's income paid for it.
//
// The savings -> Bills move stays neutral (#1681). A tagged refund nets in the
// pot. Untagged spending is unchanged: it still lowers both figures. Atlas
// reads the tag and matches nothing else (rule 17); Forecast stays the only
// calculator.
//
// Path: an invented provider payload -> the real observer and live plan
// (acceptance harness dataOf, the route the surplus suites use: the server
// entry reads the repository's own payee rules, which do not name this
// invented employer) -> the real Stack page scripts (waterfall and the item's
// sheet). The simulator case savings-paid-from-pot runs the full worker.
// Invented household only.
// `node test/test-savings-paid-from-pot.js`
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const H = require('./acceptance/harness');
const { loadStackPage } = require('./lib/budget-page-harness');
const { withInventedCards } = require('./lib/invented-card-evidence');

const DAY = '2026-10-14';
const TAG = 731;
const GOAL = 'commitment:tagged';
let checks = 0;
const eq = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; console.log('  PASS  ' + label); };
const text = h => (h || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const pay = H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' });
// The household moves $80 from Savings into Bills, then buys the item from Bills.
const fromSavings = H.lm({ date: '2026-10-11', amount: 80, account: 'savings',
  payee: 'AA101 TFR-TO FAKE-BILLS-1063', originalName: 'AA101 TFR-TO FAKE-BILLS-1063' });
const intoBills = H.lm({ date: '2026-10-11', amount: -80, account: 'chequing-a',
  payee: 'AA101 TFR-FR FAKE-SAV-2001', originalName: 'AA101 TFR-FR FAKE-SAV-2001' });
const buy = tagged => H.lm({ date: '2026-10-12', amount: 80, account: 'chequing-a', payee: 'Invented shop',
  ...(tagged ? { tags: [TAG] } : {}) });
// A sorted purchase carries a category, so it cannot belong to a Savings item (#2249 fail-closed rule).
const buySorted = H.lm({ date: '2026-10-12', amount: 80, account: 'chequing-a', payee: 'Invented shop', category: 'Groceries' });
const refund = H.lm({ date: '2026-10-13', amount: -20, account: 'chequing-a', payee: 'Invented shop return', tags: [TAG] });

function household(transactions) {
  const w = H.baseWorld(DAY);
  w.savingsPool = true;
  w.commitments = [{ id: 'tagged', label: 'Invented tagged goal', date: '2026-11-12', amount: 100,
    confidence: 'confirmed', flexibility: 'required', sinkingFund: true }];
  w.tags = [{ id: TAG, name: 'Invented tag one' }];
  w.links = [{ goalRef: { kind: 'commitment', id: 'tagged' }, tagId: String(TAG), occurrenceDate: '2026-11-12',
    effectiveFrom: '2026-10-01', effectiveThrough: '2026-11-26' }];
  w.transactions = transactions;
  w.debts = withInventedCards(w.asOf, w.debts || []);
  const { data, error } = H.dataOf(w);
  if (error) throw error;
  return data;
}

(async () => {
  const serve = async transactions => {
    const data = household(transactions);
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered', 'the Stack page renders the served document');
    const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
    const asOf = F.budgetAsOf(data);
    const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
    const funding = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice });
    const tally = funding?.rows.find(row => row.key === GOAL)?.commitmentCost?.taggedSpend || null;
    const whole = text(page.sandbox.window.StackSheet.html(page.context(), 'savings:' + GOAL));
    return {
      bad: view.balanceAfterDeductions, surplus: view.stackSummary.surplus.amount,
      itemTerm: view.stackSummary.surplus.terms?.savingsItemSpending,
      waterfall: text(page.blockHtml('waterfall')),
      other: (/Other spending (\$[\d,.]+)/.exec(text(page.blockHtml('cards'))) || [])[1] || null,
      tally: tally && [tally.status, tally.amount],
      sheet: whole.slice(whole.indexOf('Invented tagged goal')),
    };
  };
  {
    console.log('1. Baseline: no purchase and no move');
    const none = await serve([pay]);
    eq([none.bad, none.surplus], [1000, 1000], 'balance after deductions and surplus are $1,000');

    console.log('2. A tagged purchase funded by a Savings -> Bills move');
    const tagged = await serve([pay, fromSavings, intoBills, buy(true)]);
    eq([tagged.bad, tagged.surplus], [none.bad, none.surplus], 'neither period figure moves: the pot paid');
    eq(tagged.itemTerm, undefined, 'no savings-item term is deducted');
    eq(/Savings items/.test(tagged.waterfall), false, 'the waterfall shows no Savings items deduction');
    eq(tagged.waterfall, none.waterfall, 'the rendered waterfall reads exactly as with no purchase');
    eq(tagged.tally, ['known', 80], 'the item counts the purchase');
    // RE-POINT (RP-SAVINGS; TL ruling 2 Dec 19, R40 Savings by name, owner decision SR2 2026-12-16, amendment 3.5: a plain goal tag
    // means paid by Savings; same rule W2f-A applied in savings-row-matches-sheet). Was Funded $20 (net share only). Hand:
    //   claim = goal 100 - Spent 80 = 20; pool = Savings 1,000 - the 80 moved to Bills = 920; no earlier goal; tagged-card
    //   reserve 0 (the purchase is a Bills-account debit, not a card); net share = min(20, 920 - 0) = 20;
    //   Funded = min(goal 100, net 20 + Spent 80) = 100; Remaining = max(Funded 100 - Spent 80, 0) = 20 (unchanged).
    eq(tagged.sheet, 'Invented tagged goal Goal $100 Funded $100 Spent $80 Remaining $20 Oct 12 Invented shop $80', 'and its sheet lists it');

    console.log('3. A tagged refund nets within the pot');
    const netted = await serve([pay, fromSavings, intoBills, ...grouped([buy(true), refund])]);
    eq([netted.bad, netted.surplus], [none.bad, none.surplus], 'the refund moves neither period figure either');
    eq(netted.tally, ['known', 60], 'the item nets $80 - $20');

    console.log('4. Control: the same purchase untagged still lowers both figures');
    const untagged = await serve([pay, fromSavings, intoBills, buy(false)]);
    // RE-POINT (RP-SAVINGS; amendment 3.7 one Budget pot + 3.3 unsorted items sit in Other spending). Was: both fall by the $80
    // (an untagged purchase deducted on top of the Budget). Hand: the Budget deduction is max(budgeted, spent) over the one pot
    //   = max(groceries 300 + restaurants 100 = 400, spent 0 + 0 + Other spending 80) = 400, the same 400 as with no purchase;
    //   BAD = income 1,400 - bills 0 - Budget 400 - mortgage 0 - credit 0 = 1,000 = Surplus. So both move by max(400, 80) - 400 = 0.
    const potDelta = Math.max(400, 80) - 400;
    eq([untagged.bad, untagged.surplus], [none.bad - potDelta, none.surplus - potDelta], 'untagged spending is inside the one Budget pot (3.7)');
    // ADDED (keeps the control discriminating now that the waterfall cannot): the untagged $80 is Other spending; the tagged
    // one is not (3.5: paid by Savings), and nothing is in Other spending with no purchase.
    eq([none.other, tagged.other, untagged.other], ['$0', '$0', '$80'], 'the untagged purchase, and only it, is Other spending');
    // #1877 lane S3 (owner name N1: the item counts only what money tags to it): this purchase carries no Savings tag, so it neither
    // counts toward the item nor withholds it, uncategorised or not. This replaces the #2249 fail-closed ruling for an
    // untagged row; both period figures above still fall by $80, as before.
    eq(untagged.tally, ['known', 0], 'and an untagged row neither counts toward the item nor blanks it');

    console.log('5. The same purchase sorted into a category cannot belong to the item');
    const sorted = await serve([pay, fromSavings, intoBills, buySorted]);
    eq(sorted.tally, ['known', 0], 'a sorted purchase leaves the item a known zero');
  }
  console.log(`\n${checks} checks passed`);
})().catch(error => { console.error(error); process.exit(1); });
