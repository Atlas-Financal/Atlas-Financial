'use strict';
/* OD-095 (Dale, #821 7416149482): the Stack waterfall's "Unassigned cash debits" row goes.
 * The posted cash no budget category claims — the held residual: an own-account transfer
 * whose other side has not posted, or a transfer a card pairs — is counted in the Budget
 * line instead, so the printed equation still adds up and the Surplus does not move.
 *
 * The fold lives in Forecast's Stack publication: stackSummary.surplus.terms.household is
 * the Budget hold plus that residual, and no unexplainedPostedCash term is published. The
 * hold itself (view.budgetHold), Balance After Deductions and the held publication
 * (heldOutflowsToConfirm.unexplainedPostedCash) are unchanged. When the held term cannot
 * be computed at all, the surplus withholds whole as before and the Budget line falls back
 * to the hold itself: the unknown residual never enters a published figure as a number.
 * When the surplus is withheld for an unrelated gap but the hold and the residual are
 * both known, the publication carries the folded figure as surplus.budgetReserve and
 * both Budget readings (the waterfall line, the Budget card's reserve row) print it
 * from there, so the residual stays counted exactly once and no Surplus is invented.
 *
 * Invented data only. Hand-computed expectations; the harness world is payroll 1,400 on
 * 2026-10-09 with Groceries 300 + Eating out 100 targets, so the Budget hold is 400.
 * `node test/ledger-simulator/unassigned-cash-folded-into-budget.js` */
const assert = require('node:assert/strict');
const H = require('../acceptance/harness.js');
const F = require('../../public/forecast.js');
const { withInventedCards } = require('../lib/invented-card-evidence');
const { loadStackPage } = require('../lib/budget-page-harness');

const payroll = () => H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll',
  account: 'chequing-a', payee: 'Invented employer' });
// A posted own-account transfer debit naming the other own account; its other side has
// not posted, so it stays held as the residual (it is not Other spending: rule 17).
const residualDebit = () => H.lm({ id: 91031, date: '2026-10-12', amount: 31, category: 'Transfer',
  account: 'chequing-a', payee: 'Invented transfer', originalName: 'AA102 TFR-TO WEEKLY-5274' });

const budgetCell = html => {
  const seg = html.split('data-row="budget"')[1] || '';
  const m = /<span class="n[^"]*" data-source="([^"]+)"[^>]*>([^<]*)<\/span>/.exec(seg);
  return m ? { source: m[1], text: m[2] } : null;
};
// Views read back through the page harness live in its sandbox realm; copy the terms
// into a plain local object so deepEqual compares values, not realm prototypes.
const plainTerms = t => t && Object.fromEntries(Object.entries(t));

async function proveUnassignedCashFoldedIntoBudget() {
  // (a) A known residual of 31 folds into the Budget line; the Surplus does not move.
  {
    const w = H.baseWorld();
    w.debts = withInventedCards(w.asOf, w.debts || []);
    w.accounts.find(row => row.id === 'chequing-a').value -= 31;
    w.transactions = [payroll(), residualDebit()];
    const { data, error } = H.dataOf(w);
    if (error) throw error;
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
    // The held publication itself is unchanged: the residual is still named there.
    assert.equal(view.heldOutflowsToConfirm.unexplainedPostedCash, 31);
    assert.equal(view.budgetHold, 400, 'the Budget hold itself does not move');
    const surplus = view.stackSummary.surplus;
    assert.deepEqual(plainTerms(surplus.terms), { income: 1400, bills: 0, household: 431, mortgage: 0, credit: 0 },
      'the household term is the hold plus the residual, and no unexplained term is published');
    assert.equal(surplus.amount, 969, 'Surplus unchanged: 1,400 - 431 = 969, as 1,400 - 400 - 31 was');
    assert.equal(view.balanceAfterDeductions, 969, 'Balance After Deductions unchanged');
    const html = page.blockHtml('waterfall');
    assert.doesNotMatch(html, /Unassigned cash debits/, 'the row is gone');
    assert.deepEqual(budgetCell(html), { source: 'stackSummary.surplus.terms.household', text: '$431' },
      'the Budget line prints the folded household term');
  }

  // (b) Zero residual: the publication and the page are exactly what they were (control).
  {
    const w = H.baseWorld();
    w.debts = withInventedCards(w.asOf, w.debts || []);
    w.transactions = [payroll()];
    const { data, error } = H.dataOf(w);
    if (error) throw error;
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
    const surplus = view.stackSummary.surplus;
    assert.deepEqual(plainTerms(surplus.terms), { income: 1400, bills: 0, household: 400, mortgage: 0, credit: 0 });
    assert.equal(surplus.amount, 1000);
    assert.equal(view.balanceAfterDeductions, 1000);
    const html = page.blockHtml('waterfall');
    assert.doesNotMatch(html, /Unassigned cash debits/);
    assert.deepEqual(budgetCell(html), { source: 'stackSummary.surplus.terms.household', text: '$400' });
  }

  // (c) R43 A, H27. Ownership gates BAD only. Count the residual once.
  {
    const w = H.baseWorld();
    w.debts = withInventedCards(w.asOf, w.debts || []);
    w.obligations = [{ id: 'inv-card-a', label: 'Invented card A minimum', debtId: 'mbna', effect: 'payment',
      frequency: 'monthly', day: 15, amount: 25, confidence: 'confirmed', payingAccount: 'chequing-a' }];
    w.accounts.find(row => row.id === 'chequing-a').value -= 25 + 31;
    w.transactions = [payroll(), residualDebit(),
      { ...residualDebit(), id: 91032, amount: '25.00', originalName: 'SEND E-TFR CARD',
        original_name: 'SEND E-TFR CARD', notes: 'card payment: MBNA' }];
    const observed = H.dataOf(w);
    if (observed.error) throw observed.error;
    const current = data => F.recommend(data.plan, w.asOf, F.budgetRecommendInputs(data, {}))
      .payPeriodViews.find(row => row.role === 'active');
    const owned = current(observed.data);
    assert.deepEqual(plainTerms(owned.stackSummary.surplus.terms),
      { income: 1400, bills: 0, household: 431, mortgage: 0, credit: 25 },
      'owned: the card payment stays in Credit and the residual folds into the household term');
    assert.equal(owned.stackSummary.surplus.amount, 944, '1,400 - 431 - 25');
    assert.equal(owned.balanceAfterDeductions, 944);

    // TL ruling R43 A (MIG-C4 item 3): unassigned cash whose card ownership cannot be read counts ONCE in the Surplus, which is
    // published at the owned figure; Balance After Deductions stays withheld. Hand value: 1,400 - (400 + 31) - 25 = 944, the 31
    // residual in the household term and the 25 debit in Credit, neither counted twice (never 1,400 - 456 - 25 = 919) nor dropped
    // (never 1,400 - 400 - 25 = 975).
    const unreadable = structuredClone(observed.data);
    unreadable.liveOverlay.currentPeriodActuals.cardMinimumOwnership = 'unavailable';
    const withheld = current(unreadable);
    assert.equal(withheld.balanceAfterDeductions, null, 'unreadable ownership still withholds BAD');
    assert.equal(withheld.stackSummary.surplus.amount, 944, 'R43 A: the owned figure, 1,400 - 431 - 25');
    assert.deepEqual(plainTerms(withheld.stackSummary.surplus.terms),
      { income: 1400, bills: 0, household: 431, mortgage: 0, credit: 25 },
      'R43 A: the residual counted once in the household term, the card debit once in Credit');
    // MIG-B1 (R43 A, H27): the unreadable clone publishes exactly the owned terms.
    assert.deepEqual(plainTerms(withheld.stackSummary.surplus.terms), plainTerms(owned.stackSummary.surplus.terms));
    assert.equal(withheld.stackSummary.surplus.budgetReserve, undefined,
      'published terms carry the folded figure; no separate reserve is published beside them');
    assert.equal(withheld.stackSummary.surplus.trust, 'estimated', 'never more certain than the owned reading');
    const page = await loadStackPage({ data: unreadable });
    assert.equal(page.status(), 'rendered');
    const html = page.blockHtml('waterfall');
    assert.doesNotMatch(html, /Unassigned cash debits/, 'no row in the unreadable state either');
    assert.deepEqual(budgetCell(html), { source: 'stackSummary.surplus.terms.household', text: '$431' },
      'the Budget line prints the folded household term once');
    assert.equal(/data-source="stackSummary\.surplus\.amount">([^<]+)/.exec(html)?.[1], '+$944',
      'the waterfall prints the owned Surplus');
  }

  // (d) Dot's served control (#2141 comment 7417579684): the hold and the residual are
  // both independently known, but the Surplus is held for an unrelated gap — a bill
  // whose amount Forecast cannot state. The folded Budget figure is still published
  // (surplus.budgetReserve), both Budget readings print it so the residual stays
  // counted exactly once, and no Surplus is invented.
  {
    const w = H.baseWorld();
    w.debts = withInventedCards(w.asOf, w.debts || []);
    w.accounts.find(row => row.id === 'chequing-a').value -= 31;
    w.bills = [{ id: 'utility', label: 'Invented utility', amount: null, frequency: 'monthly', day: 15,
      confidence: 'confirmed', payingAccount: 'chequing-a' }];
    w.transactions = [payroll(), residualDebit()];
    const { data, error } = H.dataOf(w);
    if (error) throw error;
    const page = await loadStackPage({ data });
    assert.equal(page.status(), 'rendered');
    const view = page.context().recommendation.payPeriodViews.find(v => v.role === 'active');
    assert.equal(view.budgetHold, 400, 'the Budget hold is independently known');
    assert.equal(view.heldOutflowsToConfirm.unexplainedPostedCash, 31, 'the posted-cash residual is independently known');
    const surplus = view.stackSummary.surplus;
    assert.equal(surplus.amount, null, 'the Surplus stays held for the unrelated gap — none is invented');
    assert.equal(surplus.terms, null, 'no surplus terms are published in this state');
    assert.equal(surplus.trust, 'unavailable');
    assert.equal(surplus.budgetReserve, 431, 'the folded Budget figure is still published: 400 + 31');
    const html = page.blockHtml('waterfall');
    assert.doesNotMatch(html, /Unassigned cash debits/, 'the row stays gone');
    assert.deepEqual(budgetCell(html), { source: 'stackSummary.surplus.budgetReserve', text: '$431' },
      'the waterfall Budget line prints the folded figure from the reserve');
    const cards = page.blockHtml('cards');
    const card = cards.match(/<details[^>]*data-stack-card="budget"[^>]*>[\s\S]*?<\/details>/)?.[0] || '';
    const reserveRow = card.match(/<li[^>]*data-row="budget-reserve"[^>]*>[\s\S]*?<\/li>/)?.[0] || '';
    // R14 (owner asked for it to go): no reserve row on the Budget card; the waterfall line above is the single home of 431.
    assert.equal(reserveRow, '', 'R14: no Budget card reserve row');
    assert.doesNotMatch(card, /data-source="stackSummary\.surplus\.budgetReserve"/, 'R14: the card prints no second folded Budget figure');
  }
}

module.exports = { proveUnassignedCashFoldedIntoBudget };
if (require.main === module) proveUnassignedCashFoldedIntoBudget()
  .then(() => console.log('PASS unassigned cash folds into the Budget line (OD-095)'))
  .catch(error => { console.error(error); process.exitCode = 1; });
