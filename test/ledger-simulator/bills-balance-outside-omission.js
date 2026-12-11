'use strict';

// #2433 (Dot's FINISH, #2307 7612159946). An unreadable purchase on a separate spending account and an unreadable purchase on Bills used to
// hold the Bills account balance and list alike. The observer now stamps one non-identifying boolean (coverageOutsideBills) only when
// every omitted row is positively on a household account other than Bills; Forecast lets that fact release the Bills balance alone, with
// its existing trust and its own date. The stamp still reads 'incomplete', so the Bills list, the spending hold, Balance After Deductions
// and every dependent total keep withholding. Bills-side, mixed, unmapped and unrelated-gap cases keep the existing hold. Invented
// household from test/acceptance/harness.js, through the real observer and Forecast; the Bills account's invented reading is 2000,
// reported as of the run date (hand-set in the harness account list).
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const F = require('../../public/forecast');

const BILLS_READING = 2000;
const DROP = account => ({ date: '2026-10-11', amount: 'unavailable', category: 'Groceries', payee: 'Invented grocer B',
  originalName: 'INVENTED GROCER B 4521', account });

function served(extra, patch, afterObserve) {
  const w = H.baseWorld();
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    H.lm({ date: '2026-10-10', amount: 40, category: 'Groceries', payee: 'Invented grocer A', account: 'chequing-b' }),
    ...extra.map(fields => H.lm(fields))];
  if (patch) patch(w);
  const { data, packet, error } = H.dataOf(w);
  assert.equal(error, null, 'the observation is applied');
  if (afterObserve) afterObserve(data);
  const advice = F.recommend(data.plan, data.plan.opening.asOf, F.budgetRecommendInputs(data, {}));
  const view = advice.payPeriodViews.find(v => v.timelineRole === 'current') || advice.payPeriodViews[0];
  return { packet, view, bills: view.stackSummary.billsAccount };
}

// Everything the spending side publishes stays withheld whenever the stamp is incomplete.
function spendingStillHeld(r, why) {
  assert.equal(r.packet.transactionCoverage, 'incomplete', why + ': the stamp still reads incomplete');
  assert.equal(r.view.balanceAfterDeductionsTrust, 'unavailable', why + ': Balance After Deductions stays Unknown');
  assert.equal(r.view.balanceAfterDeductions ?? null, null, why + ': Balance After Deductions is not a number');
  assert.equal(r.view.budgetProgress.household.actual.amount, null, why + ': the household total stays Unknown');
  assert.equal(r.bills.transactions, null, why + ': the Bills list stays withheld (its own completeness is not proved)');
  assert.equal(r.bills.status, 'unavailable', why + ': the Bills list is unavailable');
}
const held = (r, why) => {
  assert.equal(r.bills.now.amount, null, why + ': the Bills balance stays withheld');
  assert.equal(r.bills.now.trust, 'unavailable', why + ': the Bills balance is Unknown');
  assert.equal(r.packet.coverageOutsideBills, undefined, why + ': no outside-Bills fact is stamped');
  spendingStillHeld(r, why);
};

async function proveBillsBalanceOutsideOmission() {
  // 0. Control: nothing omitted. The reading and the list publish as before; no new field.
  const control = served([]);
  assert.equal(control.packet.transactionCoverage, 'complete');
  assert.equal(control.packet.coverageOutsideBills, undefined, 'a complete stamp carries no outside-Bills fact');
  assert.equal(control.bills.now.amount, BILLS_READING);
  assert.equal(control.bills.now.trust, 'estimated');
  assert.equal(control.bills.status, 'ready');

  // 1. One unreadable row, positively on the separate spending account: the Bills balance publishes with its existing trust and date,
  //    and nothing else is released. The list stays withheld even though the balance qualifies.
  const outside = served([DROP('chequing-b')]);
  assert.equal(outside.packet.coverageOutsideBills, true, 'every omitted row is proved outside Bills');
  assert.equal(outside.bills.now.amount, BILLS_READING, 'the same dated Bills reading, not recalculated');
  assert.equal(outside.bills.now.trust, 'estimated', 'its existing trust');
  assert.equal(outside.bills.now.asOf, control.bills.now.asOf, 'its own date');
  spendingStillHeld(outside, 'outside the Bills account');
  // Privacy: one boolean only; the packet never names an account, row, date or amount for it.
  const blob = JSON.stringify(outside.packet.coverageOutsideBills);
  assert.equal(blob, 'true');

  // 2. Several omitted rows, every one outside Bills (spending account and the card): still released.
  const twoOutside = served([DROP('chequing-b'), DROP('card-a')]);
  assert.equal(twoOutside.packet.coverageOutsideBills, true);
  assert.equal(twoOutside.bills.now.amount, BILLS_READING);
  spendingStillHeld(twoOutside, 'two rows outside Bills');

  // 3. The unreadable row is on Bills: the existing hold stands on the balance and the list.
  held(served([DROP('chequing-a')]), 'Bills-side omission');

  // 4. Mixed: one omitted row outside Bills and one on Bills. Held.
  held(served([DROP('chequing-b'), DROP('chequing-a')]), 'mixed omissions');

  // 5. An unrelated coverage gap beside an outside-Bills omission is not made complete by it: a valid row on an account the map
  //    does not know leaves 'row-unmapped' in the stamp. Held. (An affirmative outside-Bills omission is not a completeness signal.)
  const unrelated = served([DROP('chequing-b'),
    { date: '2026-10-10', amount: 12, category: 'Groceries', payee: 'Invented', account: 'no-such-account', providerAccountId: 99999 }]);
  assert.ok(unrelated.packet.transactionCoverageCauses.includes('row-unmapped'), 'the unrelated gap is in the stamp');
  held(unrelated, 'unrelated gap beside an outside omission');

  // 6. The omission is outside Bills but a posted Bills movement is newer than the dated Bills balance: Forecast cannot prove the
  //    balance includes it, so the reading stays withheld. The reading is dated two days before as-of after the observation is applied
  //    (the observer itself refuses a stale reading), with one posted Bills debit on the day after that date.
  const newer = served([DROP('chequing-b'), { date: '2026-10-13', amount: 30, category: 'Utilities', payee: 'Invented utility', account: 'chequing-a' }],
    null, data => {
      for (const row of data.liveOverlay.observedCash.accounts) if ((row.accountId || row.id) === 'chequing-a') row.evidenceDate = '2026-10-12';
    });
  assert.equal(newer.packet.coverageOutsideBills, true, 'the omission itself is still proved outside Bills');
  assert.equal(newer.bills.now.amount, null, 'a newer posted Bills movement keeps the reading withheld');
  assert.equal(newer.bills.now.trust, 'unavailable');
  spendingStillHeld(newer, 'newer Bills movement');

  // 7. Conflicting pending copies of ONE identity (the observer counts the identity once, as before). When the copies sit on different
  //    accounts and one is Bills, the refused group includes Bills, whichever copy comes first. Held in both input orders; when every
  //    copy is outside Bills the balance publishes.
  const dup = (account, amount) => ({ id: 5001, date: '2026-10-11', amount, category: 'Groceries', payee: 'Invented duplicate', account, pending: true });
  for (const [why, rows] of [['outside copy first', [dup('chequing-b', 11), dup('chequing-a', 12)]],
    ['Bills copy first', [dup('chequing-a', 12), dup('chequing-b', 11)]]]) {
    const mixedIdentity = served(rows);
    assert.deepEqual(mixedIdentity.packet.transactionCoverageCauses, ['row-dropped'], why + ': the identity is dropped and counted once');
    held(mixedIdentity, 'conflicting copies across Bills and another account (' + why + ')');
  }
  const bothOutside = served([dup('chequing-b', 11), dup('chequing-b', 12)]);
  assert.equal(bothOutside.packet.coverageOutsideBills, true, 'every copy is outside Bills');
  assert.equal(bothOutside.bills.now.amount, BILLS_READING);
  spendingStillHeld(bothOutside, 'conflicting copies all outside Bills');
}

module.exports = { proveBillsBalanceOutsideOmission };
if (require.main === module) proveBillsBalanceOutsideOmission().then(() => console.log('PASS Bills balance releases only when every omitted row is outside Bills'),
  error => { console.error(error); process.exitCode = 1; });
