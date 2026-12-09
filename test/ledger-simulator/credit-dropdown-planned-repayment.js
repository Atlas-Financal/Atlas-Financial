'use strict';

// D3c (owner, Dale, 2026-12-03; LEAD 15 record 7393686012 and the owner's worked example 7389636665).
// The income tile's Credit dropdown shows each card's planned repayment (its minimum due this period) and
// what has been paid toward it. The paid figure is capped at the planned repayment and counts only #2138's
// evidence: a posted paying-side payment paired to that card. A pending payment does not count, and a
// payment that lands on the card with no paying-side debit paired to it does not count. The tile line is
// the sum: the capped paid total over the sum of the planned repayments. The Surplus and the Credit stack
// are not this change's surface; where a case pins a Surplus figure it is #2138's arithmetic, unchanged.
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

async function read(world, rows, { minimum = 20, twoCards = false, secondMinimum = null, asOf, earlyPayment, confirmed = true, earlierMinimum = false, issuerCutoff, qualifiedSurplus = false, extraSent = [], extraObligation, noteLegs } = {}) {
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
    if (extraSent.length) obligation.sentPayments = (obligation.sentPayments || []).concat(extraSent.map((r, i) => ({
      scheduledDate: obligation.date, currency: 'cad', confirmed: true, pending: false, intent: 'minimum',
      debitId: 'invented-split-debit-' + i, fundingAccountId: 'chequing-a', ...r })));
    if (noteLegs) candidate.data.plan.cardMinimumCategoryEvidence = { source: 'lunchmoney-minimum-category', asOf: candidate.asOf,
      payments: noteLegs.map((leg, i) => ({ id: obligation.id, scheduledDate: obligation.date, confirmed: true, intent: 'minimum',
        currency: 'cad', fundingAccountId: 'chequing-a', pending: false, cashIncludedAsOf: candidate.asOf,
        evidence: 'card-statement-minimum-note', debitId: String(i + 1).repeat(64).slice(0, 64), ...leg })) };
    if (extraObligation) candidate.data.plan.obligations.push(extraObligation);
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
    const match = html.match(new RegExp(`data-debt-id="${id}"[\\s\\S]*?</li>`));
    return match ? text(match[0]) : null;
  };
  const tile = text(html.match(/<li class="wf-line wf-credit[\s\S]*?<\/button>/)[0]);
  const line = id => view.stackSummary.credit.lines.find(row => row.id === id);
  const surplus = text(html.match(/<div class="wf-slab" data-row="surplus">[\s\S]*?<\/section>/)?.[0] || '');
  return { view, views: ctx.recommendation.payPeriodViews, line, rowOf, tile, surplus };
}

async function proveCreditDropdownPlannedRepayment() {
  const world = loadWorld();

  // Case 1, the owner's worked example: minimum 20. A 100 grocery charge posts on the card.
  // Before any payment: the row is the planned 20, unpaid (never 120: the charge is Budget spending).
  // Surplus 1,000 − 150 hold − 20 minimum still counted (#2138) = 830.
  const before = await read(world, [purchase]);
  assert.equal(before.line('travelvisa').minimum.amount, 20);
  assert.equal(before.line('travelvisa').minimumPaid.amount, 0, 'case 1: nothing paid toward the minimum yet');
  assert.equal(before.line('travelvisa').minimumCovered.value, false);
  assert.equal(before.view.stackSummary.credit.totals.minimumsDue.amount, 20);
  assert.equal(before.view.stackSummary.credit.totals.minimumsPaidCapped.amount, 0);
  assert.match(before.rowOf('travelvisa'), /Invented travelvisa \$0 \/ \$20$/, 'case 1: the row is $0 / $20 before the payment');
  assert.match(before.tile, /^− Credit \$0 \/ \$20$/, 'case 1: the tile line is $0 / $20');
  assert.equal(before.view.stackSummary.surplus.amount, 830, 'case 1: Surplus 1,000 − 150 − 20 = 830 before the payment');

  // Then a 100 payment to the card posts, paired to it: the paid figure is the capped 20, never 100,
  // and the Surplus rises by exactly the 20 minimum the payment absorbed (#2138's arithmetic).
  const after = await read(world, [purchase, ...postedPayment(100)]);
  assert.equal(after.line('travelvisa').minimumPaid.amount, 20, 'case 1: the paid figure is capped at the planned 20');
  assert.equal(after.line('travelvisa').minimumCovered.value, true);
  assert.equal(after.view.stackSummary.credit.totals.minimumsPaidCapped.amount, 20);
  assert.match(after.rowOf('travelvisa'), /Invented travelvisa \$20 \/ \$20$/, 'case 1: the row is $20 / $20 after the payment');
  assert.match(after.tile, /^− Credit \$20 \/ \$20$/, 'case 1: the tile line is still $20 in total');
  assert.equal(after.view.stackSummary.surplus.amount, 850, 'case 1: Surplus 1,000 − 150 = 850 after the payment');
  assert.equal(after.view.stackSummary.surplus.amount - before.view.stackSummary.surplus.amount, 20,
    'case 1: the Surplus rises by the 20 minimum, no more');

  // Case 2: two cards. Card A minimum 20 with the same 100 purchase counted in the Budget and a posted
  // paired payment of 20; Card B minimum 35, no payment. Tile = 20 + 35 = 55, paid side 20.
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
  assert.match(two.rowOf('travelvisa'), /Invented travelvisa \$20 \/ \$20$/, 'case 2: card A reads $20 / $20');
  assert.match(two.rowOf('mbna'), /Invented mbna \$0 \/ \$35$/, 'case 2: card B reads $0 / $35');
  assert.match(two.tile, /^− Credit \$20 \/ \$55$/, 'case 2: the tile line is $20 / $55');
  assert.equal(two.view.stackSummary.surplus.amount, 815, 'case 2: Surplus 1,000 − 150 − 35 = 815; only A\'s coverage released cash');

  // Case 3: a pending payment of the full 20 does not flip the line (paid back still shows it, marked
  // pending, as before; the planned-repayment figure counts posted evidence only).
  const pending = await read(world, [pendingPayment(20)]);
  assert.equal(pending.line('travelvisa').paidBack.amount, 20, 'case 3: control — paid back includes the pending debit');
  assert.ok(pending.line('travelvisa').paidBack.reasons.includes('includes-pending'));
  assert.equal(pending.line('travelvisa').minimumPaid.amount, 0, 'case 3: a pending payment pays nothing toward the minimum');
  assert.equal(pending.line('travelvisa').minimumCovered.value, false);
  assert.match(pending.rowOf('travelvisa'), /Invented travelvisa \$0 \/ \$20$/, 'case 3: the row stays $0 / $20');
  assert.match(pending.tile, /^− Credit \$0 \/ \$20$/, 'case 3: the tile line stays $0 / $20');
  assert.equal(pending.view.stackSummary.surplus.amount, 830, 'case 3: no Surplus rise from a pending payment');

  // Case 4: a 50 payment lands on the card with no paying-side debit paired to it: it cancels nothing.
  const unpaired = await read(world, [unpairedReceipt(50)]);
  assert.equal(unpaired.line('travelvisa').minimumPaid.amount, 0, 'case 4: an unpaired receipt pays nothing toward the minimum');
  assert.equal(unpaired.line('travelvisa').minimumCovered.value, false);
  assert.match(unpaired.rowOf('travelvisa'), /Invented travelvisa \$0 \/ \$20$/, 'case 4: the row stays $0 / $20');
  assert.match(unpaired.tile, /^− Credit \$0 \/ \$20$/, 'case 4: the tile line stays $0 / $20');

  // Case 5: a partial posted paired payment of 12 against the 20 minimum: paid-so-far 12 of 20,
  // the remaining 8 still stands as owed (minimumCovered false, the minimum still counts in full).
  const partial = await read(world, [...postedPayment(12)]);
  assert.equal(partial.line('travelvisa').minimumPaid.amount, 12, 'case 5: the paid-so-far figure is the posted 12, under the cap');
  assert.equal(partial.line('travelvisa').minimumCovered.value, false);
  assert.match(partial.rowOf('travelvisa'), /Invented travelvisa \$12 \/ \$20$/, 'case 5: the row is $12 / $20');
  assert.match(partial.tile, /^− Credit \$12 \/ \$20$/, 'case 5: the tile line is $12 / $20');

  // The issuer's remaining minimum already reflects the first payment.
  // Display only the second posted payment as satisfying this minimum.
  const datedPayment = (amount, date) => postedPayment(amount)
    .map(([account, value, , kind, extra]) => [account, value, date, kind, extra]);
  const preCutoff = datedPayment(17, '2026-09-19');
  const postCutoff = datedPayment(16, '2026-09-21');
  const issuerOpts = { minimum: 24, asOf: '2026-09-22', issuerCutoff: '2026-09-20' };
  const issuer = await read(world, [...preCutoff, ...postCutoff], issuerOpts);
  assert.equal(issuer.line('travelvisa').stillToPayBack.amount, 8, 'the issuer minimum still has eight left');
  assert.equal(issuer.line('travelvisa').minimumPaid.amount, 16, 'the payment already reflected does not fill the paid numerator');
  assert.match(issuer.rowOf('travelvisa'), /\$16 \/ \$24$/);
  assert.match(issuer.tile, /\$16 \/ \$24$/);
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
  assert.match(control.tile, /^− Credit \$0 \/ \$20$/, 'case 6: the tile line is $0 / $20');
  const mbnaRow = control.rowOf('mbna');
  assert.ok(mbnaRow === null || !/\$\d/.test(mbnaRow), 'case 6: no figure is invented for the card with no minimum due', mbnaRow);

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
    assert.match(result.rowOf('travelvisa'), new RegExp('\\$' + paid + ' / \\$20$'));
    assert.match(result.tile, new RegExp('\\$' + paid + ' / \\$20$'));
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
  assert.equal(earlyLine.deduction.alreadyCounted, 100, 'the charge is deducted above in Budget');
  assert.deepEqual([paidEarly.view.stackSummary.surplus.amount, paidEarly.view.stackSummary.surplus.terms.credit], [850, 0],
    'the same proved minimum must not be reserved again in Surplus');
  assert.match(paidEarly.surplus, /Surplus after deductions \+\$850/);
  assert.equal(earlyLine.deduction.amount, 0, 'the Credit deduction agrees with the published Surplus term');
  const partlyEarly = await read(world, [countedPurchase, ...priorPair(12)], { ...dueWindow, earlyPayment: 12 });
  assert.equal(partlyEarly.line('travelvisa').minimumCovered.value, false);
  assert.equal(partlyEarly.line('travelvisa').deduction.amount, 88, 'only the proved part of the spill is cancelled');
  const unconfirmedEarly = await read(world, [countedPurchase, ...priorPair(100)], { ...dueWindow, earlyPayment: 100, confirmed: false });
  assert.equal(unconfirmedEarly.line('travelvisa').deduction.amount, 100, 'unconfirmed evidence cancels no spill');
  const noSpill = await read(world, priorPair(100), { ...dueWindow, earlyPayment: 100 });
  assert.equal(noSpill.line('travelvisa').deduction.amount, 100, 'the no-charge period outflow is unchanged');

  // #2301: one minimum met by two paired, noted payments, one sent in the previous pay period and one in the due
  // period. Hand-computed: minimum 20 = 12 + 8, so the row is paid 20 / 20 (it read 8 / 20: only the due-period
  // leg counted). A single 20 payment reads 20 / 20 in either period, so the split reads the same as the whole.
  const leg = (amount, date) => postedPayment(amount).map(([account, value, , kind, extra]) => [account, value, date, kind, extra]);
  const splitOptions = { asOf: '2026-10-06', earlyPayment: 0 };
  const split = await read(world, [...leg(12, '2026-09-30'), ...leg(8, '2026-10-03')], splitOptions);
  assert.equal(split.line('travelvisa').minimumPaid.amount, 20, 'a minimum split over two periods counts both payments');
  assert.equal(split.line('travelvisa').minimumCovered.value, true);
  assert.match(split.rowOf('travelvisa'), /\$20 \/ \$20$/);
  assert.match(split.tile, /\$20 \/ \$20$/);
  assert.equal(split.line('travelvisa').paidBack.amount, 8, 'the due period keeps only its own cash');
  // Short of the minimum together: the early leg is still unproved, so only the due-period payment shows.
  const shortSplit = await read(world, [...leg(12, '2026-09-30'), ...leg(5, '2026-10-03')], splitOptions);
  assert.equal(shortSplit.line('travelvisa').minimumPaid.amount, 5, 'two legs short of the minimum count nothing early');
  assert.equal(shortSplit.line('travelvisa').minimumCovered.value, false);
  // A leg with no card-side receipt is unpaired: the pair is not proved, so the early leg stays out.
  const unpairedLeg = await read(world, [...leg(12, '2026-09-30'), postedPayment(8)[0].slice(0, 2).concat(['2026-10-03', 'cash', postedPayment(8)[0][4]])], splitOptions);
  assert.equal(unpairedLeg.line('travelvisa').minimumPaid.amount, 8, 'an unpaired leg does not complete the split');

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

module.exports = { proveCreditDropdownPlannedRepayment, loadWorld, read, postedPayment, pendingPayment };

if (require.main === module) {
  proveCreditDropdownPlannedRepayment()
    .then(() => console.log('PASS the Credit dropdown shows planned repayments and their capped paid figures'))
    .catch(error => { console.error(error); process.exit(1); });
}
