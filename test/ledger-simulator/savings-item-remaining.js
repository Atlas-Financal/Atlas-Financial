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

function amounts(html) {
  return new Map([...html.matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)]
    .map(([, label, cell]) => [label, walk(cell).text]));
}

async function opened(data) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  assert.ok(page.blockHtml('cards').includes('data-stack-sheet="savings:' + ITEM + '"'));
  const view = page.context().recommendation.payPeriodViews.find(period => period.timelineRole === 'current');
  const savings = view.stackSummary.savings;
  const item = savings.items.find(row => row.id === ITEM);
  const html = page.sandbox.StackSheet.html(page.context(), 'savings:' + ITEM);
  const detail = savings.details.find(row => row.key === ITEM);
  const { itemFunding: funding, fundingBasis, commitmentCost } = detail;
  // The Stack row as the household reads it: the one list item that opens this sheet.
  const rowHtml = (page.blockHtml('cards').match(new RegExp('<li[^>]*data-stack-sheet="savings:' + ITEM + '"[\\s\\S]*?</li>')) || [''])[0];
  return { card: [item.saved, item.needed], terms: amounts(html), funding, fundingBasis, spend: commitmentCost.taggedSpend, retainedAsOf: page.sandbox.StackSheet.savingsRowFacts(page.context(), detail)?.retainedAsOf, text: walk(html).text, rowText: walk(rowHtml).text, rowHtml };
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
  assert.deepEqual([after.terms.get('Funded'), after.terms.get('Remaining')], ['$59.66', '$222.86']); // Remaining: the goal 251.85 less the $28.99 spent, whatever was funded

  const sparse = Memory.create();
  await update(sparse, event, 0, 29000);
  const refunded = await opened(await update(sparse, event, 3, 29000));
  assert.equal(refunded.card[0], 38.15, 'after the earlier refund the later item receives what the observed pot leaves after the earlier goal');
  assert.equal(refunded.terms.get('Spent'), '$28.99');
  expectWithheld(refunded); // Funded is unproven here, so the Goal and Remaining are dashes together
}

async function proveOverspentItemRemaining() {
  for (const [opening, funded, over, notice] of [
    [26000, '$8.15', 20.84, '$20.84 over the funded amount'],
    [28084, '$28.99', null, null],
  ]) {
    const memory = Memory.create();
    const event = cardPurchase();
    await update(memory, event, 0, opening);

    // The same tagged purchase remains spent when its funding move posts.
    for (const day of [1, 4]) {
      const result = await opened(await update(memory, event, day, opening));
      assert.deepEqual(['Funded', 'Spent', 'Remaining'].map(label => result.terms.get(label)),
        [funded, '$28.99', '$222.86']);
      assert.equal(result.funding.remaining.amount, 222.86, 'Remaining is the goal less Spent, not the funded amount less Spent');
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
  assert.equal(item.fundingBasis?.plannedCost ?? null, page.fundingBasis?.plannedCost ?? null);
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

  for (const [cash, fullyFunded] of [[50370, true], [50369, false]]) {
    const memory = Memory.create();
    const initialData = await update(memory, event, 0, cash);
    const initial = await opened(initialData);
    await assertAssistantMatchesSavingsSheet(initialData, fullyFunded);
    assert.equal(initial.spend.amount, 0, 'clean covered window establishes no spending');
    assert.equal(initial.fundingBasis?.plannedCost, 251.85);
    assert.equal(initial.fundingBasis?.funded, fullyFunded, 'one cent short is not funded');
    const chargedData = await update(memory, event, 1, cash);
    const charged = await opened(chargedData);
    await assertAssistantMatchesSavingsSheet(chargedData, fullyFunded);
    assert.equal(charged.spend.amount, 28.99);
    assert.equal(charged.fundingBasis?.plannedCost, 251.85, 'spend never shrinks the planned cost');
    assert.equal(charged.fundingBasis?.funded, fullyFunded, 'the earlier funded status survives the charge');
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
  assert.equal(overspent.fundingBasis?.funded, true, 'spending more than planned does not erase funding already achieved');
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
  assert.deepEqual(terms(spend), ['$251.85', '$27.93', '$223.92'], 'a warm pre-roll read proves and shows the opening');

  const rolled = await opened(await show(memory, 14));
  assert.deepEqual(rolled.card, [null, null], 'the earlier occurrence is not poured into current Savings');
  // The tally-only row after the roll publishes no Goal, so Remaining is a dash there (Atlas, #2387); Funded and Spent survive.
  const afterRoll = [spend.terms.get('Funded'), spend.terms.get('Spent'), '—'];
  assert.deepEqual(terms(rolled), afterRoll, 'the previously published opening and current tally survive the rollover');
  assert.equal(rolled.funding.funded.trust, spend.funding.funded.trust, 'keep the opening’s original trust');
  assert.equal(rolled.fundingBasis, undefined, 'display history cannot create a Funded badge');
  assert.doesNotMatch(rolled.rowHtml, /sc-badge/);
  assert.match(rolled.rowText, /\$251\.85/);
  assert.doesNotMatch(rolled.rowText, /spent|saved/, 'the row has one format, funded of goal');
  assert.deepEqual(terms(await opened(await show(memory, 24))), afterRoll, 'the tally survives through the final visible day');

  const afterCutoff = await loadStackPage({ data: await show(memory, 25) });
  assert.equal(afterCutoff.status(), 'rendered');
  assert.ok(!afterCutoff.blockHtml('cards').includes('data-stack-sheet="savings:' + ITEM + '"'));

  const cold = await opened(await show(Memory.create(), 14));
  assert.deepEqual(terms(cold), ['—', '$27.93', '—'], 'a complete cold read still cannot invent an opening, and publishes no Goal, so Remaining is a dash');

  const reconfigured = Memory.create();
  await show(reconfigured, 0);
  await show(reconfigured, 1);
  const changed = await opened(await show(reconfigured, 14, input => editDate(11, input)));
  assert.deepEqual(terms(changed), ['—', '$27.93', '—'], 'a changed occurrence cannot borrow the prior opening');

  const partial = Memory.create();
  await show(partial, 0);
  await show(partial, 1);
  const shortRead = await opened(await show(partial, 14, config, 30));
  assert.equal(shortRead.funding.funded.amount, null, 'retained or withheld spending cannot carry an opening');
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
  // The observed balance funds the open goals due-date-first and an open goal claims its goal less its tagged Spent, with no card
  // reserve for that same spend (Dot, #2307 7563892628). Before the card is paid the 28.99 is still in the observed pot, so loom
  // holds 290 - 251.85 = 38.15 of its 222.86 claim; after the payment the pot is 261.01 and it holds 9.16: one subtraction.
  assert.deepEqual([original.card, afterCharge.card, afterMove.card], [[38.15, 251.85], [38.15, 222.86], [9.16, 222.86]],
    'the claim follows the goal less its Spent and the share follows the observed balance, once');
  // Cold zero can show its current allocation. Remaining is the goal less the known Spent (Dale, #821 7556473671): the
  // whole $251.85 when nothing is spent, from the same figures cold or warm.
  assert.deepEqual([...original.terms], [['Goal', '$251.85'], ['Funded', '$38.15'], ['Spent', '$0'], ['Remaining', '$251.85']]);
  const unchanged = Memory.create(), futurePurchase = build(SEED, 'savings-card', 3);
  await update(unchanged, futurePurchase, 0, 29000);
  const emptyAgain = await opened(await update(unchanged, futurePurchase, 1, 29000));
  assert.deepEqual([...emptyAgain.terms], [['Goal', '$251.85'], ['Funded', '$38.15'], ['Spent', '$0'], ['Remaining', '$251.85']]);

  // Remaining is the goal less the known Spent, but only where the Goal itself is published (Atlas, #2387). Here Funded is
  // unproven, so the Goal is withheld and Remaining is a dash with it, whether Spent is known or retained.
  for (const data of [shortened, coldShortWindow]) expectWithheld(await opened(data));
  for (const data of [coldAfterPayment, afterSwitch, retained]) {
    const known = await opened(data);
    assert.equal(known.terms.get('Spent'), '$28.99');
    assert.equal(known.terms.get('Goal'), '—');
    expectWithheld(known);
  }
  assert.match((await opened(shortened)).terms.get('Spent'), /\$28\.99.*as of/i, 'the retained tally still has its date');
  await assertAssistantMatchesSavingsSheet(shortened, null);

  const ambiguousMemory = Memory.create(), ambiguous = billsPurchase(5);
  await update(ambiguousMemory, ambiguous, 0, 33000);
  const unclear = await opened(await update(ambiguousMemory, ambiguous, 6, 33000));
  assert.equal(unclear.terms.get('Spent'), '$28.99');
  // Funded is unproven here, so the Goal is withheld and Remaining is a dash with it (Atlas, #2387).
  assert.equal(unclear.terms.get('Goal'), '—');
  assert.equal(unclear.terms.get('Remaining'), '—');

  const laterTransfer = billsPurchase(1), laterMemory = Memory.create();
  await update(laterMemory, laterTransfer, 0, 33000);
  const priorToTransfer = await opened(await update(laterMemory, laterTransfer, 1, 33000));
  assert.equal(priorToTransfer.terms.get('Remaining'), '$222.86', 'goal 251.85 less 28.99; it used to be derived from the stored opening');
  const afterTransfer = await opened(await update(laterMemory, laterTransfer, 6, 33000));
  assert.equal(afterTransfer.terms.get('Spent'), '$28.99');
  assert.equal(afterTransfer.terms.get('Remaining'), '—', 'after the transfer Funded is unproven, the Goal is withheld and Remaining is a dash with it');

  // An earlier reading placed the purchase before the withdrawal. The
  // corrected ledger now puts it after the withdrawal, just as above.
  const correctedMemory = Memory.create();
  await update(correctedMemory, event, 0, 33000);
  await update(correctedMemory, event, 1, 33000);
  assert.equal((await opened(await update(correctedMemory, ambiguous, 6, 33000))).terms.get('Remaining'), '—');

  for (const result of [afterCharge, afterMove]) {
    assert.deepEqual(['Funded', 'Spent', 'Remaining'].map(label => result.terms.get(label)), ['$38.15', '$28.99', '$222.86'],
      'Funded is the pre-purchase share; Remaining is the goal less the purchase, counted once');
  }

  await proveEarlierItemActivity();
  await proveOverspentItemRemaining();
  await proveSavingsFundingBasis();
  await proveTallyOnlyOpeningAfterPayPeriodRoll();
  if (served) {
    for (const data of [charged, moved]) {
      const browser = await H.openBudget(data, { view: 'stack' });
      try {
        await browser.page.locator('[data-stack-card="savings"] > summary').click();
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
