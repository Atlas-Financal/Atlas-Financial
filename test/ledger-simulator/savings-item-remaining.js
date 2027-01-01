'use strict';

// #1809. The earlier Savings goal takes its full share. The later goal is only
// partly funded when its tagged card purchase posts, before Savings pays the card.
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');
const { build } = require('./habits');
const { date } = require('./household');
const { update, cardPurchase, SEED, CHARGE, ITEM } = require('./savings-item-remaining-fixture');
const { opened } = require('../lib/savings-item-page');

// The two legs prove an unlabelled Savings → Bills transfer. Neither names
// an item. The tagged Bills purchase can land before or after that transfer.
function billsPurchase(purchaseDay) {
  const event = build(SEED, 'park-return', 1);
  const move = event.transfers.find(row => row.from === 'pool' && row.to === 'bills');
  const [purchase] = event.purchases;
  const ids = new Set([move.debit, move.receipt, ...purchase.ids]);
  const resize = row => ({ ...row, cents: Math.sign(row.cents) * CHARGE });
  event.rows = event.rows.filter(row => ids.has(row.id)).map(row => ({
    ...resize(row), ...(purchase.ids.includes(row.id) ? { tags: [72102], sync: purchaseDay, when: purchaseDay } : {}),
  }));
  event.entries = event.entries.filter(row => ids.has(row.id)).map(row =>
    ({ ...resize(row), ...(purchase.ids.includes(row.id) ? { day: purchaseDay } : {}) }));
  event.transfers = [{ ...move, cents: CHARGE }];
  event.purchases = [{ ...purchase, versions: purchase.versions.map(row => ({ ...resize(row), day: purchaseDay, when: purchaseDay })) }];
  assert.equal(move.at, 4);
  return event;
}

const expectWithheld = result => assert.equal(result.terms.get('Remaining'), '—',
  'an unproven remaining balance is displayed as a dash');

async function proveEarlierItemActivity() {
  // A purchase at the earlier goal frees some of the pot for the later goal.
  // The full refund restores the original priority need, but only AFTER the
  // later goal has spent. Identical endpoint needs cannot prove its opening.
  const event = build(SEED, 'savings-refund', 1);
  const target = build(SEED, 'savings-card', 2);
  const [earlierPurchase, refund] = event.rows;
  event.refundGroup = [earlierPurchase.id, refund.id];
  assert.equal(earlierPurchase.cents, 2151);
  refund.cents = -earlierPurchase.cents;
  refund.when = 3;
  refund.sync = 3;
  const refundEntry = event.entries.find(entry => entry.id === refund.id);
  refundEntry.day = refund.when;
  refundEntry.cents = refund.cents;
  target.rows[0].tags = [72102];
  event.rows.push(...target.rows);
  event.entries.push(...target.entries);
  event.purchases.push(...target.purchases);

  const observed = Memory.create();
  const before = await opened(await update(observed, event, 1, 29000));
  assert.equal(before.card[0], 59.66, 'the earlier purchase has released another $21.51 to the later goal');
  const after = await opened(await update(observed, event, 2, 29000));
  assert.deepEqual([after.terms.get('Funded'), after.terms.get('Remaining')], ['$59.66', '$30.67']); // by hand: share 59.66 - 28.99 = 30.67; Funded 30.67 + 28.99 (SR2)

  const sparse = Memory.create();
  await update(sparse, event, 0, 29000);
  const refunded = await opened(await update(sparse, event, 3, 29000));
  assert.equal(refunded.card[0], 9.16, 'after the earlier refund the later item receives what the pot leaves after the earlier goal and its own purchase: 290 - 251.85 - 28.99');
  assert.equal(refunded.terms.get('Spent'), '$28.99');
  // Funded = share 9.16 + spent 28.99, Remaining 9.16 (SR2; no stored opening is read).
  assert.deepEqual(['Funded', 'Remaining'].map(label => refunded.terms.get(label)), ['$38.15', '$9.16']);
}

async function proveOverspentItemRemaining() {
  // The purchase is owed from the share at once: 8.15 (or 28.99) less 28.99 leaves 0, before the card is paid and after. Funded = 0 + 28.99 and
  // nothing is left of it (SR2). The overspend notice keeps its own separately proved pre-spend basis (the opening at the purchase), so it does
  // not move with the share: 28.99 - 8.15 = 20.84; with no such basis it is withheld (#2307).
  for (const [opening, expected] of [
    [26000, { 1: ['$28.99', 20.84, '$20.84 over the funded amount'], 4: ['$28.99', 20.84, '$20.84 over the funded amount'] }],
    [28084, { 1: ['$28.99', null, null], 4: ['$28.99', null, null] }],
  ]) {
    const memory = Memory.create();
    const event = cardPurchase();
    await update(memory, event, 0, opening);

    // The same tagged purchase remains spent when its funding move posts.
    for (const day of [1, 4]) {
      const [funded, over, notice] = expected[day];
      const result = await opened(await update(memory, event, day, opening));
      assert.deepEqual(['Funded', 'Spent', 'Remaining'].map(label => result.terms.get(label)),
        [funded, '$28.99', '$0']);
      assert.equal(result.funding.remaining.amount, 0, 'nothing is left of what was set aside');
      assert.equal(result.funding.overspend?.amount ?? null, over);
      assert.equal(result.text.includes('over the funded amount'), notice !== null);
      if (notice) assert.ok(result.text.includes(notice), 'the sheet discloses spending beyond funding');
    }
  }
}

async function assertAssistantMatchesSavingsSheet(data, expectedFundedFlag) {
  const page = await opened(data);
  const { forecast } = require('../../scripts/assistant-packet').buildPacket({
    data, periods: null, env: {}, questionsMarkdown: '',
  });
  assert.equal(forecast.savingsItems?.status, 'ok', 'the packet publishes the Savings items, not only diagnostic status');
  const item = forecast.savingsItems.items.find(row => row.id === ITEM);
  assert.ok(item, 'the same Savings item is present');
  const displayMoney = number => '$' + new Intl.NumberFormat('en-CA', {
    minimumFractionDigits: Number.isInteger(number) ? 0 : 2, maximumFractionDigits: 2,
  }).format(number);
  assert.equal(item.fundedAmount == null ? '—' : displayMoney(item.fundedAmount), page.terms.get('Funded'));
  if (item.spent.status === 'known') {
    assert.equal(displayMoney(item.spent.amount), page.terms.get('Spent').split(' · as of ')[0]);
    assert.equal(item.spent.retainedAsOf ?? null, page.retainedAsOf ?? null, 'a retained amount keeps its original date');
  } else {
    assert.equal(item.spent.status, 'withheld');
    assert.equal(item.spent.amount, null, 'withheld spend is not a zero');
    assert.equal(page.terms.get('Spent'), '—');
  }
  assert.equal(item.fundingBasis?.funded ?? null, expectedFundedFlag);
  // The packet names the Goal the sheet prints, also where the page publishes no funding basis. By hand: this goal costs 251.85 in every world here.
  assert.equal(item.fundingBasis?.plannedCost, 251.85);
  assert.equal(displayMoney(item.fundingBasis.plannedCost), page.terms.get('Goal'));
  assert.deepEqual(Object.keys(item.spent).sort(),
    item.spent.retainedAsOf ? ['amount', 'retainedAsOf', 'status'] : ['amount', 'status'],
    'no transaction evidence or provider identifiers enter the item projection');
}

async function proveSavingsFundingBasis() {
  const event = cardPurchase();
  // The Savings tag is the trigger (Dale, #1877 lane S3): an ordinary untagged debit that is unreviewed neither counts
  // nor withholds, so the clean covered window still establishes no spending and the item shows its funding.
  const heldInput = input => {
    const row = input.payload.transactions.find(tx => tx.id === 410000);
    assert.ok(row, 'the ordinary untagged debit lies in the watched window');
    row.status = 'unreviewed';
  };
  const unrelatedData = await update(Memory.create(), event, 0, 50370, 120, heldInput);
  const unrelated = await opened(unrelatedData);
  await assertAssistantMatchesSavingsSheet(unrelatedData, true);
  assert.equal(unrelated.spend.status, 'known', 'an unrelated unreviewed debit does not withhold the item');
  assert.equal(unrelated.spend.amount, 0);
  assert.equal(unrelated.fundingBasis?.funded, true);

  // The badge compares the current share with the published claim. Before the purchase the claim is the whole goal; once the
  // purchase is tagged the claim is the goal less that Spent, and the purchase leaves the pot at once (amendment 3.1, part 3), so the same cash is
  // needed: 251.85 + 28.99 + 222.86 = 503.70. The next lower qualified balance demotes it. [cash, funded before the purchase, funded after it]
  for (const [cash, fullyFunded, afterCharge] of [[50370, true, true], [50369, false, false], [47471, false, false], [47470, false, false]]) {
    const memory = Memory.create();
    const initialData = await update(memory, event, 0, cash);
    const initial = await opened(initialData);
    await assertAssistantMatchesSavingsSheet(initialData, fullyFunded);
    assert.equal(initial.spend.amount, 0, 'clean covered window establishes no spending');
    assert.equal(initial.fundingBasis?.plannedCost, 251.85);
    assert.equal(initial.fundingBasis?.funded, fullyFunded, 'one cent short is not funded');
    const chargedData = await update(memory, event, 1, cash);
    const charged = await opened(chargedData);
    await assertAssistantMatchesSavingsSheet(chargedData, afterCharge);
    assert.equal(charged.spend.amount, 28.99);
    assert.equal(charged.fundingBasis?.plannedCost, 251.85, 'spend never shrinks the planned cost');
    assert.equal(charged.fundingBasis?.funded, afterCharge, 'funded is the current share against the goal less Spent: one cent short of it is not funded');
  }

  const expensive = build(SEED, 'savings-card', 1);
  const shares = expensive.purchases[0].ids;
  for (const entry of [...expensive.rows, ...expensive.entries]) if (shares.includes(entry.id)) entry.cents = 26000;
  for (const entry of expensive.rows) if (shares.includes(entry.id)) entry.tags = [72102];
  for (const version of expensive.purchases[0].versions) version.cents = 26000;
  const overspend = Memory.create();
  await update(overspend, expensive, 0, 50370);
  const overspent = await opened(await update(overspend, expensive, 1, 50370));
  assert.equal(overspent.spend.amount, 260);
  assert.equal(overspent.fundingBasis?.plannedCost, 251.85);
  assert.equal(overspent.fundingBasis?.funded, false, 'spent at or above the goal: the published claim is zero, so the SHARED funded flag stays false (Dot #2307, #2422 ruling: the current-page badge is the separate spentGoal fact, see savings-open-goal-spent-badge.js)');
}

async function proveTallyOnlyOpeningAfterPayPeriodRoll() {
  const event = build(SEED, 'savings-card', 1);
  for (const row of event.rows) if (event.purchases[0].ids.includes(row.id)) row.tags = [72102];
  const editDate = (offset, input) => {
    input.data.plan.commitments.find(goal => goal.id === 'loom').date = date(offset);
    input.accountMap.savingsLinks.links.find(link => link.goalRef.id === 'loom').occurrenceDate = date(offset);
  };
  const config = input => editDate(10, input);
  const show = (memory, day, edit = config, history = 120) => update(memory, event, day, 29000, history, edit);
  const terms = result => ['Funded', 'Spent', 'Remaining'].map(label => result.terms.get(label));
  const memory = Memory.create();
  await show(memory, 0);
  const spend = await opened(await show(memory, 1));
  // By hand: this goal is due first, 290 - 27.93 covers its 251.85 - 27.93 = 223.92; Funded = 223.92 + 27.93 = 251.85 (SR2).
  assert.deepEqual(terms(spend), ['$251.85', '$27.93', '$223.92'], 'a warm pre-roll read shows the current share and what was spent');

  // Once the goal's own date has passed it is finished: it takes no share, and it stays Completed in every later pay period (owner, 2027-01-01),
  // with its dated Spent of its Goal. Its Funded is what had been set aside, 251.85 (SR2), where an earlier reading of the same occurrence proved
  // that, and its Remaining is 251.85 - 27.93 = 223.92. A cold read, a changed occurrence or a short window has no such proof and shows a dash for both.
  const rolled = await opened(await show(memory, 14));
  assert.deepEqual(rolled.card, [null, null], 'the earlier occurrence is not poured into current Savings');
  const afterRoll = ['—', spend.terms.get('Spent'), '—'];
  const proved = ['$251.85', spend.terms.get('Spent'), '$223.92'];
  assert.deepEqual(terms(rolled), proved, 'the finished goal keeps its tally, what had been set aside and what was left of it');
  assert.equal(rolled.terms.get('Goal'), '$251.85');
  assert.equal(rolled.funding.funded.amount, 251.85);
  assert.equal(rolled.fundingBasis, undefined, 'display history cannot create a Funded verdict');
  const completedRow = 'Invented loom | ✓ | Completed | $27.93 spent of $251.85';
  assert.match(rolled.rowHtml, /sc-badge/);
  assert.equal(rolled.rowText, completedRow, 'the row is the Completed badge with Spent of its Goal');
  assert.deepEqual(terms(await opened(await show(memory, 24))), proved, 'the tally survives the two weeks');

  const afterCutoff = await loadStackPage({ data: await show(memory, 25) });
  assert.equal(afterCutoff.status(), 'rendered');
  assert.ok(afterCutoff.blockHtml('cards').includes('data-stack-sheet="savings:' + ITEM + '"'), 'a finished goal with a known tally above zero stays, whatever its age (later owner rule)');

  const cold = await opened(await show(Memory.create(), 14));
  assert.deepEqual(terms(cold), afterRoll, 'a cold read has no proof of what had been set aside');
  assert.equal(cold.rowText, completedRow, 'it is Completed all the same');

  const reconfigured = Memory.create();
  await show(reconfigured, 0);
  await show(reconfigured, 1);
  const changed = await opened(await show(reconfigured, 14, input => editDate(11, input)));
  assert.deepEqual(terms(changed), afterRoll, 'a changed occurrence cannot borrow a prior figure');

  const partial = Memory.create();
  await show(partial, 0);
  await show(partial, 1);
  const shortRead = await opened(await show(partial, 14, config, 30));
  assert.equal(shortRead.funding.funded.amount, null, 'retained or withheld spending cannot carry a figure');
  expectWithheld(shortRead);
}

async function proveSavingsItemRemaining({ served = false } = {}) {
  const memory = Memory.create(), event = cardPurchase();
  // A $290 opening funds the earlier goal's full $251.85, leaving $38.15
  // for loom. Its $28.99 purchase leaves $9.16, before and after the card payment.
  const before = await update(memory, event, 0, 29000);
  const charged = await update(memory, event, 1, 29000);
  const moved = await update(memory, event, 4, 29000);
  const shortened = await update(memory, event, 6, 29000, 30);
  // Even a complete read after the payment is not the earlier item allocation.
  const coldAfterPayment = await update(Memory.create(), event, 4, 29000);
  const coldShortWindow = await update(Memory.create(), event, 6, 29000, 30);
  const switched = Memory.create();
  await update(switched, event, 0, 29000);
  switched.observeBudget('different-invented-household');
  const afterSwitch = await update(switched, event, 1, 29000);
  const retained = Live.withLatestCompleteRefresh({ data: moved, checkedAt: date(4) + 'T18:00:00Z' }, {
    source: 'provider', checkedAt: date(5) + 'T18:00:00Z', reason: 'current-observation-unavailable',
  });
  assert.ok(shortened.liveOverlay.retainedSavingsSpend?.rows.some(row => row.key === ITEM));
  assert.ok(retained.liveOverlay.retainedRefresh);
  const [original, afterCharge, afterMove] = await Promise.all([before, charged, moved].map(opened));
  // The observed balance funds the open goals due-date-first and an open goal claims its goal less its tagged Spent. By hand: before the
  // purchase loom holds 290 - 251.85 = 38.15 of 251.85. The 28.99 on the card is owed from that share at once, and counts once (amendment 3.1,
  // part 3): 38.15 - 28.99 = 9.16 of 222.86. When the card is paid the pot itself is 261.01, and 261.01 - 251.85 = 9.16 again.
  assert.deepEqual([original.card, afterCharge.card, afterMove.card], [[38.15, 251.85], [9.16, 222.86], [9.16, 222.86]],
    'the claim follows the goal less its Spent, and the purchase leaves the share once, before and after the card is paid');
  // Funded = share + spent, at most the goal, and Remaining = Funded less spent (SR2, 2026-12-16): with nothing spent both are the share of
  // 38.15, from the same figures cold or warm.
  assert.deepEqual([...original.terms], [['Goal', '$251.85'], ['Funded', '$38.15'], ['Spent', '$0'], ['Remaining', '$38.15']]);
  const unchanged = Memory.create(), futurePurchase = build(SEED, 'savings-card', 3);
  await update(unchanged, futurePurchase, 0, 29000);
  const emptyAgain = await opened(await update(unchanged, futurePurchase, 1, 29000));
  assert.deepEqual([...emptyAgain.terms], [['Goal', '$251.85'], ['Funded', '$38.15'], ['Spent', '$0'], ['Remaining', '$38.15']]);

  // Remaining is published only where the Goal itself is (#2387). A retained or withheld Spent keeps Funded, Goal and Remaining as
  // dashes together. Where the Spent is current and known: share 9.16, so Funded = 9.16 + 28.99 = 38.15 and Remaining 9.16 (SR2). It never
  // reads a stored opening.
  for (const data of [shortened, coldShortWindow]) expectWithheld(await opened(data));
  for (const data of [coldAfterPayment, afterSwitch, retained]) {
    const known = await opened(data);
    assert.equal(known.terms.get('Spent'), '$28.99');
    assert.equal(known.terms.get('Goal'), '$251.85');
    assert.equal(known.card[0], 9.16);
    assert.equal(known.terms.get('Funded'), '$38.15', 'the sheet shows the card\u2019s current share and what was spent');
    assert.equal(known.terms.get('Remaining'), '$9.16');
  }
  assert.match((await opened(shortened)).terms.get('Spent'), /\$28\.99.*as of/i, 'the retained tally still has its date');
  await assertAssistantMatchesSavingsSheet(shortened, null);

  const ambiguousMemory = Memory.create(), ambiguous = billsPurchase(5);
  await update(ambiguousMemory, ambiguous, 0, 33000);
  const unclear = await opened(await update(ambiguousMemory, ambiguous, 6, 33000));
  assert.equal(unclear.terms.get('Spent'), '$28.99');
  // The order of the Bills purchase against the transfer does not matter to the sheet. By hand: the pot is 330 - 28.99 = 301.01, so loom's share
  // is 301.01 - 251.85 = 49.16; Funded = 49.16 + 28.99 = 78.15, Remaining 49.16 (SR2).
  assert.equal(unclear.card[0], 49.16);
  assert.equal(unclear.terms.get('Funded'), '$78.15');
  assert.deepEqual([unclear.terms.get('Goal'), unclear.terms.get('Remaining')], ['$251.85', '$49.16']);

  const laterTransfer = billsPurchase(1), laterMemory = Memory.create();
  await update(laterMemory, laterTransfer, 0, 33000);
  const priorToTransfer = await opened(await update(laterMemory, laterTransfer, 1, 33000));
  // Paid from Bills, and nothing has left Savings for it yet: the pot is still 330 (amendment 3.5, effect (a)), so 330 - 251.85 = 78.15 is left.
  assert.equal(priorToTransfer.terms.get('Remaining'), '$78.15', 'what the pot still holds for the goal before the transfer');
  const afterTransfer = await opened(await update(laterMemory, laterTransfer, 6, 33000));
  assert.equal(afterTransfer.terms.get('Spent'), '$28.99');
  assert.equal(afterTransfer.card[0], 49.16);
  assert.equal(afterTransfer.terms.get('Funded'), '$78.15', 'after the transfer Funded is the current share 49.16 and the 28.99 spent');
  assert.equal(afterTransfer.terms.get('Remaining'), '$49.16');

  // An earlier reading placed the purchase before the withdrawal. The
  // corrected ledger now puts it after the withdrawal, just as above.
  const correctedMemory = Memory.create();
  await update(correctedMemory, event, 0, 33000);
  await update(correctedMemory, event, 1, 33000);
  assert.equal((await opened(await update(correctedMemory, ambiguous, 6, 33000))).terms.get('Remaining'), '$49.16');

  // The purchase counts once, before the card is paid and after: share 9.16, Funded 9.16 + 28.99 = 38.15, Remaining 9.16 (SR2).
  for (const result of [afterCharge, afterMove]) {
    assert.deepEqual(['Funded', 'Spent', 'Remaining'].map(label => result.terms.get(label)), ['$38.15', '$28.99', '$9.16']);
  }

  await proveEarlierItemActivity();
  await proveOverspentItemRemaining();
  await proveSavingsFundingBasis();
  await proveTallyOnlyOpeningAfterPayPeriodRoll();
  if (served) {
    for (const data of [charged, moved]) {
      const browser = await H.openBudget(data, { view: 'stack' });
      try {
        await browser.page.locator('[data-stack-card="savings"] > summary .sc-go').click();
        await browser.page.locator('[data-stack-sheet="savings:' + ITEM + '"]').click();
        const dialog = browser.page.getByRole('dialog');
        const figures = amounts(await dialog.innerHTML());
        assert.deepEqual(['Funded', 'Spent', 'Remaining'].map(key => figures.get(key)), ['$38.15', '$28.99', '$9.16']);
        assert.deepEqual(browser.errors, []);
      } finally {
        await browser.close();
      }
    }
  }
}

module.exports = { proveSavingsFundingBasis, proveSavingsItemRemaining, update, opened, SEED, ITEM };
if (require.main === module) {
  proveSavingsItemRemaining({ served: process.argv.includes('--served') }).finally(() => H.closeBrowser())
    .catch(error => { console.error(error); process.exitCode = 1; });
}
