'use strict';

// Dale's Income equation shows the Credit deduction once. The dropdown shows the period's posted repayment
// over spending while a balance remains, or minimum progress if only the minimum needs money. Keep the
// separate capped minimum proofs and #2138's cash arithmetic even where the paid card leaves the dropdown.
//
// Invented aggregate card-coverage world (income 1,000.00, groceries hold 150.00, opening 500.00).
// Every expected value below is hand-computed from those inputs, not read back from Forecast.
const assert = require('node:assert/strict');
const { loadStackPage } = require('../lib/budget-page-harness');
const Live = require('../../scripts/live-plan');

function loadWorld() {
  const registry = require.resolve('../../docs/connectivity/transaction-identity.json');
  const aggregate = require.resolve('../fixtures/card-coverage-aggregate-world');
  const modules = [registry, require.resolve('../fixtures/card-backfill-data'), aggregate];
  const previous = modules.map(id => [id, require.cache[id]]);
  require.cache[registry] = { id: registry, loaded: true, exports: { rules: [], billPaymentPayees: [] } };
  try {
    return require(aggregate).world;
  } finally {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  }
}

const purchase = ['card', 100, null, 'purchase'];
// A pending payment is the noted Bills debit only (a pending card-side credit is a different case).
const pendingPayment = amount => ['bills', amount, null, 'cash', {
  notes: 'card payment: Travel Visa', is_pending: true, status: 'pending',
}];
// A posted payment is the Bills debit and the card receipt, paired to the card.
function postedPayment(amount) {
  return [
    ['bills', amount, null, 'cash', {
      payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer',
      notes: 'card payment: Travel Visa',
    }],
    ['card', -amount, null, 'credit', {
      payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer',
    }],
  ];
}
// A payment that lands on the card with no paying-side debit paired to it.
const unpairedReceipt = amount => ['card', -amount, null, 'credit', {
  payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer',
}];

const text = html => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

async function read(world, rows, { minimum = 20, twoCards = false, secondMinimum = null, asOf, earlyPayment, confirmed = true, earlierMinimum = false, issuerCutoff, qualifiedSurplus = false } = {}) {
  const incomeRule = { eventId: 'payroll', payeePattern: 'Invented employer deposit',
    atlasAccountId: 'chequing-a', direction: 'credit' };
  const input = world(rows, { asOf, twoCards, identity: { rules: qualifiedSurplus ? [incomeRule] : [], billPaymentPayees: [] },
    ...(qualifiedSurplus ? { windowStart: '2026-09-04', policy: { rule: 'aggregate-per-card-per-pay-period',
      opening: { asOf: '2026-09-04', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } } } : {}),
    edit(candidate) {
    const obligation = candidate.data.plan.obligations[0];
    obligation.amount = minimum;
    if (earlyPayment != null) {
      const scheduledDate = qualifiedSurplus ? '2026-09-23' : '2026-09-30';
      const dueDate = qualifiedSurplus ? scheduledDate : '2026-10-05';
      obligation.date = scheduledDate;
      obligation.statementOccurrences = [{ scheduledDate, dueDate, minimum, currency: 'cad', confidence: 'confirmed',
        ...(qualifiedSurplus ? { statementDate: '2026-09-05' } : {}) }];
      if (earlyPayment > 0) obligation.sentPayments = [{ scheduledDate,
        postedOn: qualifiedSurplus ? '2026-09-10' : scheduledDate,
        amount: earlyPayment, currency: 'cad', confirmed, pending: false, intent: 'minimum',
        debitId: 'invented-early-minimum-debit', fundingAccountId: 'chequing-a',
        cashIncludedAsOf: qualifiedSurplus ? '2026-09-18' : '2026-10-02' }];
    }
    if (issuerCutoff) {
      const scheduledDate = '2026-09-23';
      obligation.date = scheduledDate;
      obligation.statementOccurrences = [{ scheduledDate, dueDate: scheduledDate, minimum,
        currency: 'cad', confidence: 'confirmed', paymentsReflectedThrough: issuerCutoff }];
    }
    if (earlierMinimum) candidate.data.plan.obligations.push({
      id: 'invented-other-occurrence', label: 'Invented prior minimum', debtId: 'travelvisa',
      effect: 'payment', frequency: 'once', date: '2026-09-23', amount: 19,
      payingAccount: 'chequing-a', confidence: 'confirmed',
    });
    if (secondMinimum != null) {
      candidate.data.plan.obligations.push({ id: 'mbna-minimum', label: 'Invented minimum', debtId: 'mbna',
        effect: 'payment', frequency: 'once', date: candidate.asOf, amount: secondMinimum,
        payingAccount: 'chequing-a', confidence: 'confirmed' });
    }
    for (const account of candidate.payload.accounts) {
      account.last_fetch = candidate.asOf + 'T17:00:00Z';
      account.plaid_last_successful_update = candidate.asOf + 'T17:00:00Z';
    }
  } });
  if (qualifiedSurplus) {
    // Independent posted income and lender evidence qualify the result, not
    // just the Credit term. No observation or publication gate is mocked.
    input.payload.categories = [{ id: 108, name: 'Payroll', is_income: true }];
    input.payload.transactions.push({ id: 706001, account_id: 3001, date: '2026-09-18',
      amount: -1000, currency: 'cad', payee: 'Invented employer deposit', category_id: 108,
      category_name: 'Payroll', is_income: true, is_pending: false, status: 'reviewed' });
    input.payload.accounts[0].balance += 1000;
    if (confirmed && earlyPayment >= minimum) {
      input.data.plan.opening.representedEvents = [{ id: 'travel', date: '2026-09-23', effectiveAsOf: '2026-09-18' }];
    }
  }
  const { data } = Live.fromObservation(input);
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const ctx = page.context();
  const view = ctx.recommendation.payPeriodViews.find(row => row.role === 'active');
  const html = page.sandbox.StackWaterfall.html(ctx, { creditOpen: true });
  const rowOf = id => {
    const match = html.match(new RegExp(`data-debt-id="${id}">([\\s\\S]*?)</li>`));
    return match ? text(match[1]) : null;
  };
  const equation = body => text(body.match(/data-row="credit">([\s\S]*?)<\/button>/)[1]);
  const tile = equation(html);
  assert.equal(equation(page.blockHtml('waterfall')), tile, 'opening Credit leaves the visible deduction unchanged');
  assert.doesNotMatch(html, /wf-credit-deduction|Deducted/, 'no second Credit deduction');
  const line = id => view.stackSummary.credit.lines.find(row => row.id === id);
  const surplus = text(html.match(/<div class="wf-slab" data-row="surplus">[\s\S]*?<\/section>/)?.[0] || '');
  const sheet = id => text(page.sandbox.StackSheet.html(ctx, 'card:' + id));
  return { sheet, view, views: ctx.recommendation.payPeriodViews, line, rowOf, tile, surplus };
}

async function proveCreditDropdownPlannedRepayment() {
  const world = loadWorld();

  // Case 1, the owner's worked example: minimum 20. A 100 grocery charge posts on the card.
  // Before any payment the row shows 100 of spending. The minimum is a separate 20.
  // Surplus 1,000 − 150 hold − 20 minimum still counted (#2138) = 830.
  const before = await read(world, [purchase]);
  assert.equal(before.line('travelvisa').minimum.amount, 20);
  assert.equal(before.line('travelvisa').minimumPaid.amount, 0, 'case 1: nothing paid toward the minimum yet');
  assert.equal(before.line('travelvisa').minimumCovered.value, false);
  assert.equal(before.view.stackSummary.credit.totals.minimumsDue.amount, 20);
  assert.equal(before.view.stackSummary.credit.totals.minimumsPaidCapped.amount, 0);
  assert.equal(before.rowOf('travelvisa'), 'Travel $0 / $100');
  assert.equal(before.tile, '− Credit $0');
  assert.equal(before.view.stackSummary.surplus.amount, 850, 'case 1: the shop is already inside the 150 hold');

  // Then a 100 payment to the card posts, paired to it: the paid figure is the capped 20, never 100,
  // and the Surplus rises by exactly the 20 minimum the payment absorbed (#2138's arithmetic).
  const after = await read(world, [purchase, ...postedPayment(100)]);
  assert.equal(after.line('travelvisa').minimumPaid.amount, 20, 'case 1: the paid figure is capped at the planned 20');
  assert.equal(after.line('travelvisa').minimumCovered.value, true);
  assert.equal(after.view.stackSummary.credit.totals.minimumsPaidCapped.amount, 20);
  assert.equal(after.line('travelvisa').currentPurchaseRemainder.amount, 0);
  assert.equal(after.rowOf('travelvisa'), null, 'no spending or minimum remains');
  assert.equal(after.tile, '− Credit $0', 'the zero deduction stays visible');
  assert.equal(after.view.stackSummary.surplus.amount, 850, 'case 1: Surplus 1,000 − 150 = 850 after the payment');
  assert.equal(after.view.stackSummary.surplus.amount - before.view.stackSummary.surplus.amount, 0,
    'case 1: the payment changes the minimum status, not Surplus');

  // Dale's example. Budget already counts the full 200. The 150 goes to Travel and meets its 20 minimum.
  const progress = await read(world, [['card', 200, null, 'purchase'], ...postedPayment(150)]);
  const travel = progress.line('travelvisa');
  assert.deepEqual([travel.currentPurchaseRepayment.amount, travel.spent.amount, travel.currentPurchaseRemainder.amount],
    [150, 200, 50]);
  assert.deepEqual([travel.minimumPaid.amount, travel.minimumCovered.value, travel.deduction.amount], [20, true, 0]);
  assert.equal(progress.rowOf('travelvisa'), 'Travel $150 / $200');
  assert.equal(progress.tile, '− Credit $0');
  assert.equal(progress.view.stackSummary.surplus.amount, 800, '1,000 less the 200 purchase once');

  // If repayment covers the purchase but the minimum is larger, only the minimum still needs money.
  const remainingMinimum = await read(world, [purchase, ...postedPayment(100)], { minimum: 120 });
  assert.equal(remainingMinimum.line('travelvisa').currentPurchaseRemainder.amount, 0);
  assert.equal(remainingMinimum.rowOf('travelvisa'), 'Travel Minimum $100 / $120');
  assert.equal(remainingMinimum.tile, '− Credit $20');

  // Case 2: card A has an open purchase and a paid minimum. Card B only has a 35 minimum.
  // Surplus: A's spilled minimum is released by its posted payment, B's 35 still counts:
  // 1,000 − 150 − 35 = 815 (before the payment it would be 795: only A's coverage moves it).
  const two = await read(world, [purchase, ...postedPayment(20)], { twoCards: true, secondMinimum: 35 });
  assert.equal(two.line('travelvisa').minimumPaid.amount, 20);
  assert.equal(two.line('travelvisa').minimumCovered.value, true);
  assert.equal(two.line('mbna').minimum.amount, 35);
  assert.equal(two.line('mbna').minimumPaid.amount, 0);
  assert.equal(two.line('mbna').minimumCovered.value, false);
  assert.equal(two.view.stackSummary.credit.totals.minimumsDue.amount, 55, 'case 2: the planned sum is 20 + 35 = 55');
  assert.equal(two.view.stackSummary.credit.totals.minimumsPaidCapped.amount, 20);
  assert.equal(two.rowOf('travelvisa'), 'Travel $20 / $100');
  assert.equal(two.rowOf('mbna'), 'Amazon Mastercard Minimum $0 / $35');
  assert.equal(two.tile, '− Credit $35');
  assert.equal(two.view.stackSummary.surplus.amount, 815, 'case 2: Surplus 1,000 − 150 − 35 = 815; only A\'s coverage released cash');

  // Case 3: a pending payment of the full 20 does not flip the line (paid back still shows it, marked
  // pending, as before; the planned-repayment figure counts posted evidence only).
  const pending = await read(world, [pendingPayment(20)]);
  assert.equal(pending.line('travelvisa').paidBack.amount, 20, 'case 3: control — paid back includes the pending debit');
  assert.ok(pending.line('travelvisa').paidBack.reasons.includes('includes-pending'));
  assert.equal(pending.line('travelvisa').minimumPaid.amount, 0, 'case 3: a pending payment pays nothing toward the minimum');
  assert.equal(pending.line('travelvisa').minimumCovered.value, false);
  assert.equal(pending.rowOf('travelvisa'), 'Travel Minimum $0 / $20');
  assert.equal(pending.tile, '− Credit $20');
  assert.equal(pending.view.stackSummary.surplus.amount, 830, 'case 3: no Surplus rise from a pending payment');

  // Case 4: a 50 payment lands on the card with no paying-side debit paired to it: it cancels nothing.
  const unpaired = await read(world, [unpairedReceipt(50)]);
  assert.equal(unpaired.line('travelvisa').minimumPaid.amount, 0, 'case 4: an unpaired receipt pays nothing toward the minimum');
  assert.equal(unpaired.line('travelvisa').minimumCovered.value, false);
  assert.equal(unpaired.rowOf('travelvisa'), 'Travel Minimum $0 / $20');
  assert.equal(unpaired.tile, '− Credit $20');
  for (const unsupported of [pendingPayment(12), unpairedReceipt(50)]) {
    const uncertain = await read(world, [purchase, unsupported]);
    assert.equal(uncertain.line('travelvisa').currentPurchaseRepayment.amount, null);
    assert.equal(uncertain.rowOf('travelvisa'), 'Travel — / $100', 'retain known spend beside an unknown repayment');
    assert.equal(uncertain.tile, '− Credit $0', 'the confirmed purchase already covers the planning line');
    assert.notEqual(uncertain.line('travelvisa').minimumCovered.value, true, 'the payment itself remains unproved');
  }

  // Case 5: a partial posted paired payment of 12 against the 20 minimum: paid-so-far 12 of 20,
  // the remaining 8 still stands as owed (minimumCovered false, the minimum still counts in full).
  const partial = await read(world, [...postedPayment(12)]);
  assert.equal(partial.line('travelvisa').minimumPaid.amount, 12, 'case 5: the paid-so-far figure is the posted 12, under the cap');
  assert.equal(partial.line('travelvisa').minimumCovered.value, false);
  assert.equal(partial.rowOf('travelvisa'), 'Travel Minimum $12 / $20');
  assert.equal(partial.tile, '− Credit $20');

  // The issuer's remaining minimum already reflects the first payment.
  // Display only the second posted payment as satisfying this minimum.
  const datedPayment = (amount, date) => postedPayment(amount)
    .map(([account, value, , kind, extra]) => [account, value, date, kind, extra]);
  const preCutoff = datedPayment(17, '2026-09-19');
  const postCutoff = datedPayment(16, '2026-09-21');
  const issuerOpts = { minimum: 24, asOf: '2026-09-22', issuerCutoff: '2026-09-20' };
  // The issuer has already reflected the first payment. Even an exact
  // match to this period's spending cannot settle the remaining minimum.
  for (const sent of [80, 100]) {
    const paid = await read(world, [...datedPayment(sent, '2026-09-19'),
      ['card', 80, '2026-09-22', 'purchase']], issuerOpts);
    assert.equal(paid.line('travelvisa').currentPurchaseRemainder.amount, 0);
    assert.equal(paid.line('travelvisa').minimumCovered.value, false);
    assert.equal(paid.rowOf('travelvisa'), 'Travel Minimum $0 / $24');
    assert.ok(paid.sheet('travelvisa').includes('Spent $80 Paid back $' + sent + ' Still owing $24 Transactions'),
      paid.sheet('travelvisa'));
  }
  // A derived purchase allocation does not include interest. With a
  // verified aggregate payment, the card still shows the full period pair.
  for (const sent of [90, 100, 150]) {
    const paid = await read(world, [...datedPayment(sent, '2026-09-19'),
      ['card', 80, '2026-09-21', 'purchase'],
      ['card', 20, '2026-09-22', 'purchase', { payee: 'INTEREST CHARGES', category_name: 'Interest' }]], issuerOpts);
    const line = paid.line('travelvisa');
    assert.equal(line.minimumPaid.amount, 0);
    assert.equal(line.currentPurchaseRepayment.amount, Math.min(100, sent));
    assert.equal(line.currentPurchaseRemainder.amount, Math.max(0, 100 - sent));
    assert.ok(paid.sheet('travelvisa').includes('Spent $100 Paid back $' + sent + ' Still owing $24 Transactions'),
      paid.sheet('travelvisa'));
    assert.equal(paid.rowOf('travelvisa'), sent < 100 ? 'Travel $90 / $100' : 'Travel Minimum $0 / $24');
  }
  const pendingCent = await read(world, [...datedPayment(100, '2026-09-19'),
    ['card', 80, '2026-09-21', 'purchase'],
    ['card', 20, '2026-09-22', 'purchase', { payee: 'INTEREST CHARGES', category_name: 'Interest' }],
    ['card', 0.01, '2026-09-22', 'purchase', { is_pending: true, status: 'pending' }]], issuerOpts);
  assert.ok(pendingCent.sheet('travelvisa').includes('Spent $100.01 Paid back $100.00 Still owing $24.00 Transactions'),
    pendingCent.sheet('travelvisa'));
  const issuer = await read(world, [...preCutoff, ...postCutoff], issuerOpts);
  assert.equal(issuer.line('travelvisa').stillToPayBack.amount, 8, 'the issuer minimum still has eight left');
  assert.equal(issuer.line('travelvisa').minimumPaid.amount, 16, 'the payment already reflected does not fill the paid numerator');
  assert.equal(issuer.rowOf('travelvisa'), 'Travel Minimum $16 / $24');
  assert.equal(issuer.tile, '− Credit $24');
  const withPending = await read(world, [...preCutoff, ...postCutoff, pendingPayment(8)], issuerOpts);
  assert.equal(withPending.line('travelvisa').minimumPaid.amount, 16, 'pending does not restore already reflected dollars to the posted numerator');
  assert.equal(withPending.line('travelvisa').minimumCovered.value, false,
    'the minimum is not covered while the post-statement remainder is still pending');
  const withPosted = await read(world, [...preCutoff, ...postCutoff, ...datedPayment(8, '2026-09-22')], issuerOpts);
  assert.equal(withPosted.line('travelvisa').minimumCovered.value, true,
    'a posted and paired replacement covers the remainder');

  // Case 6 (control): a second card with no minimum due this period contributes 0 to the tile line
  // and gets no paid/unpaid figure of its own.
  const control = await read(world, [], { twoCards: true });
  assert.equal(control.view.stackSummary.credit.totals.minimumsDue.amount, 20, 'case 6: the tile sum is card A\'s 20 alone');
  assert.equal(control.tile, '− Credit $20');
  assert.equal(control.rowOf('mbna'), null, 'a quiet card with no minimum has no row');

  // The issuer places this minimum in the new period. A uniquely attributed posted
  // payment in the old period pays that occurrence, not the new period's cash.
  for (const [amount, confirmed] of [[0, true], [12, true], [34, true], [34, false]]) {
    const rows = amount ? postedPayment(amount).map(([a, n, , k, extra]) => [a, n, '2026-09-30', k, extra]) : [];
    const result = await read(world, rows, { asOf: '2026-10-06', earlyPayment: amount, confirmed });
    const line = result.line('travelvisa');
    const paid = confirmed ? Math.min(amount, 20) : 0;
    assert.equal(result.view.start, '2026-10-02');
    const due = result.view.bills.filter(row => row.id === 'sim-card-minimum' || row.id === 'travel');
    assert.deepEqual(Array.from(due, row => row.date), ['2026-10-05'], 'exactly one occurrence in the due window');
    if (amount && confirmed) assert.equal(due[0].householdPaymentStatus, amount >= 20 ? 'paid' : 'partial');
    const actualPeriod = result.views.find(view => view.start === '2026-09-18');
    const earlierLine = actualPeriod.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
    assert.equal(earlierLine.paidBack.amount, amount, 'the old period retains the cash on its actual posting date');
    assert.equal(earlierLine.minimum.amount, null, 'no second scheduled occurrence in the cash window');
    assert.equal(line.paidBack.amount, 0, 'no generic paid-back cash moves to the due period');
    assert.equal(result.view.stackSummary.credit.totals.deduction.amount, 20, 'the existing cash deduction does not read the display proof');
    assert.equal(result.view.stackSummary.credit.totals.minimumsPaidCapped.amount, paid);
    assert.equal(line.minimumPaid.amount, paid, 'the exact early proof credits the later due minimum only');
    assert.equal(result.rowOf('travelvisa'), paid === 20 ? null : 'Travel Minimum $' + paid + ' / $20');
    assert.equal(result.tile, amount ? '− Credit —' : '− Credit $20',
      'an unsupported Surplus deduction stays unknown even when the card minimum is known');
  }
  const earlyRows = postedPayment(12).map(([a, n, , k, extra]) => [a, n, '2026-09-30', k, extra]);
  const unrelated = await read(world, [...earlyRows, ...postedPayment(7)], { asOf: '2026-10-06', earlyPayment: 12 });
  assert.equal(unrelated.line('travelvisa').paidBack.amount, 7, 'the new period keeps its separate payment');
  assert.equal(unrelated.line('travelvisa').minimumPaid.amount, 12, 'generic payments are not added to the occurrence proof');

  const competing = await read(world, earlyRows, { asOf: '2026-10-06', earlyPayment: 12, earlierMinimum: true });
  const closest = competing.views.find(view => view.start === '2026-09-18');
  assert.equal(closest.stackSummary.credit.lines.find(row => row.id === 'travelvisa').minimum.amount, 19);
  assert.equal(competing.line('travelvisa').minimumPaid.amount, 0, 'do not use a debit in both card-minimum views');

  // One current grocery purchase is already counted in Budget. The same
  // posted, paired payment meets the minimum whether it lands early or in
  // the due window; only its dated cash stays in the earlier window.
  const countedPurchase = ['card', 100, '2026-09-19', 'purchase'];
  const priorPair = (amount) => postedPayment(amount)
    .map(([account, value, , kind, extra]) => [account, value, '2026-09-10', kind, extra]);
  const currentPair = postedPayment(100)
    .map(([account, value, , kind, extra]) => [account, value, '2026-09-19', kind, extra]);
  const dueWindow = { asOf: '2026-09-22', minimum: 100, qualifiedSurplus: true };
  const onTime = await read(world, [countedPurchase, ...currentPair], { ...dueWindow, earlyPayment: 0 });
  assert.equal(onTime.line('travelvisa').deduction.amount, 0, 'the paid minimum has no extra spill on a charge counted in Budget');
  assert.deepEqual([onTime.view.stackSummary.surplus.amount, onTime.view.stackSummary.surplus.terms.credit], [850, 0]);
  assert.match(onTime.surplus, /Surplus after deductions \+\$850/);
  const paidEarly = await read(world, [countedPurchase, ...priorPair(100)], { ...dueWindow, earlyPayment: 100 });
  const earlyLine = paidEarly.line('travelvisa');
  assert.equal(earlyLine.minimumCovered.value, true);
  assert.equal(earlyLine.minimumPaid.amount, 100);
  assert.equal(earlyLine.paidBack.amount, 0, 'no old cash is moved to the current period');
  assert.equal(paidEarly.rowOf('travelvisa'), 'Travel $0 / $100', 'the earlier payment leaves current spending open');
  assert.equal(earlyLine.deduction.alreadyCounted, 100, 'the charge is deducted above in Budget');
  assert.deepEqual([paidEarly.view.stackSummary.surplus.amount, paidEarly.view.stackSummary.surplus.terms.credit], [850, 0],
    'the same proved minimum must not be reserved again in Surplus');
  assert.match(paidEarly.surplus, /Surplus after deductions \+\$850/);
  assert.equal(earlyLine.deduction.amount, 0, 'the Credit deduction agrees with the published Surplus term');
  const partlyEarly = await read(world, [countedPurchase, ...priorPair(12)], { ...dueWindow, earlyPayment: 12 });
  assert.equal(partlyEarly.line('travelvisa').minimumCovered.value, false);
  assert.equal(partlyEarly.line('travelvisa').deduction.amount, 0, 'the current purchase covers the planning amount even with only 12 paid early');
  const unconfirmedEarly = await read(world, [countedPurchase, ...priorPair(100)], { ...dueWindow, earlyPayment: 100, confirmed: false });
  assert.equal(unconfirmedEarly.line('travelvisa').deduction.amount, 0, 'the budgeted purchase alone establishes the overlap');
  const noSpill = await read(world, priorPair(100), { ...dueWindow, earlyPayment: 100 });
  assert.equal(noSpill.line('travelvisa').deduction.amount, 100, 'the no-charge period outflow is unchanged');

  const upcoming = await read(world, earlyRows, { asOf: '2026-10-01', earlyPayment: 12 });
  const future = upcoming.views.find(view => view.start === '2026-10-02');
  const futureLine = future.stackSummary.credit.lines.find(row => row.id === 'travelvisa');
  assert.equal(futureLine.minimum.amount, 20, 'the scheduled minimum is visible in the upcoming due period');
  assert.equal(futureLine.minimumPaid.amount, null, 'the not-yet-active due view keeps its published unknown');
  assert.equal(futureLine.minimumPaid.trust, 'unavailable');
  assert.ok(futureLine.minimumPaid.reasons.includes('future-not-observed'));
  assert.equal(futureLine.minimumCovered.value, 'unknown');
  assert.equal(futureLine.minimumCovered.trust, 'unavailable');
}

module.exports = { proveCreditDropdownPlannedRepayment };

if (require.main === module) {
  proveCreditDropdownPlannedRepayment()
    .then(() => console.log('PASS Credit shows the equation deduction and open spending or minimum progress'))
    .catch(error => { console.error(error); process.exit(1); });
}
