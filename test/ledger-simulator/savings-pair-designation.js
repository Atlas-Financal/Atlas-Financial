'use strict';

// #1798. Two Savings items (home insurance and property tax in the household;
// invented "kite" and "loom" here) are paid from the Savings pot, and the
// household's Bills list also carries a recurring item of the same payee and
// amount. Dale and Grok Bot ruled these two pairs are Savings items: a posted
// payment that carries the item's exact tag ID counts once against that item and
// never settles the Bills occurrence. Only a link the private settings flag
// (`savingsPair: true`, tag links only) gets that treatment. A tag that is not
// flagged, on a payment that also matches a recurring Bill, is "to confirm" and
// holds back both sides (Grok Bot's 13:55 MST ruling). A recurring match with no
// tag, and a familiar tag name on a different tag ID, are unchanged.
//
// Invented fixtures only. The expected cents and row IDs are written here and
// are independent of the Forecast figures they check: 31.25 + 48.75 = 80.00.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');
const { walk } = require('../lib/served-visibility');

const FIRST = { tag: 72101, item: 'kite', payee: 'Invented kiln', cents: 3125, day: '2026-10-12', due: 12 };
const SECOND = { tag: 72102, item: 'loom', payee: 'Invented ember', cents: 4875, day: '2026-10-13', due: 13 };
const PAIRS = [FIRST, SECOND];
const TOTAL = 8000;

function world({ flagged = true, billsMatch = true, tagged = true, tagOf = pair => pair.tag, extraTag = null,
  asOf = '2026-10-14' } = {}) {
  H.resetCaptures();
  const w = H.baseWorld(asOf);
  w.savingsPool = true;
  w.tags = [{ id: FIRST.tag, name: 'Invented item one' }, { id: SECOND.tag, name: 'Invented item two' },
    ...(extraTag ? [extraTag] : [])];
  w.commitments = PAIRS.map((pair, i) => ({ id: pair.item, date: '2026-11-' + (20 + i), label: 'Invented ' + pair.item,
    amount: 300, confidence: 'confirmed', sinkingFund: true }));
  w.links = PAIRS.map((pair, i) => ({ tagId: pair.tag, goalRef: { kind: 'commitment', id: pair.item },
    occurrenceDate: w.commitments[i].date, effectiveFrom: '2026-10-01', effectiveThrough: '2026-12-31',
    ...(flagged ? { savingsPair: true } : {}) }));
  w.bills = billsMatch ? PAIRS.map(pair => ({ id: 'bill-' + pair.item, label: 'Invented ' + pair.item + ' bill',
    payee: pair.payee, amount: pair.cents / 100, frequency: 'monthly', day: pair.due, confidence: 'confirmed',
    rule: { postingDateRule: 'due-or-up-to-two-days-after' } })) : [];
  const payments = PAIRS.map(pair => H.lm({ date: pair.day, amount: pair.cents / 100, category: 'Utilities',
    account: 'chequing-a', payee: pair.payee, ...(tagged ? { tagIds: [tagOf(pair)] } : {}) }));
  w.transactions = [
    H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }),
    ...payments,
  ];
  w.amountHistory = { transactions: w.transactions };
  return w;
}

function read(options) {
  const observation = H.dataOf(world(options));
  assert.ifError(observation.error);
  const { data, packet } = observation;
  const asOf = F.budgetAsOf(data);
  const inputs = F.budgetRecommendInputs(data);
  const advice = F.recommend(data.plan, asOf, inputs);
  const pub = F.savingsFundingPublication(advice.savingsFunding, { asOf, advice });
  const ids = new Map(); // payment cents -> the packet's local row id
  for (const row of packet.transactions) if (PAIRS.some(pair => pair.cents / 100 === row.amount)) ids.set(Math.round(row.amount * 100), row.id);
  const settled = packet.representedActuals.filter(row => row.id.startsWith('bill-'));
  const evidence = (packet.savingsLinks?.evidence || []).filter(row => [...ids.values()].includes(row.transactionRef));
  const spent = Object.fromEntries(PAIRS.map(pair => [pair.item,
    Math.round(100 * (pub.rows.find(row => row.key === 'commitment:' + pair.item)?.commitmentCost?.taggedSpend?.amount ?? 0))]));
  return { data, packet, ids, settled, evidence, spent, classes: Object.fromEntries(PAIRS.map(pair => [pair.item,
    F.classifyCurrentPeriodTransaction(packet.transactions.find(row => row.id === ids.get(pair.cents)), data.plan,
      { packet, currentPeriodActuals: packet }).kind])) };
}

const postedFor = (result, pair) => result.evidence.filter(row =>
  row.transactionRef === result.ids.get(pair.cents) && row.state === 'posted' && row.occurrenceKey?.startsWith(pair.item + '@'));
const settledFrom = (result, pair) => result.settled.filter(row => row.transactionId === result.ids.get(pair.cents)
  || (row.transactionIds || []).includes(result.ids.get(pair.cents)));

function assertSavingsOnly(result, label) {
  for (const pair of PAIRS) {
    assert.equal(postedFor(result, pair).length, 1, label + ': one posted Savings evidence row for ' + pair.item);
    assert.equal(settledFrom(result, pair).length, 0, label + ': no Bills settlement from the ' + pair.item + ' payment');
    assert.equal(result.spent[pair.item], pair.cents, label + ': the ' + pair.item + ' tally is its own payment');
    assert.notEqual(result.classes[pair.item], 'bill', label + ': the payment is not classified as a Bills payment');
  }
  assert.equal(result.spent[FIRST.item] + result.spent[SECOND.item], TOTAL, label + ': the two tallies total 80.00');
  assert.equal(result.packet.transactions.filter(row => row.representedBill === true && PAIRS.some(pair => pair.cents / 100 === row.amount)).length, 0,
    label + ': neither payment is marked as a represented Bills payment');
}

function assertBillsOnly(result, label) {
  for (const pair of PAIRS) {
    assert.equal(settledFrom(result, pair).length, 1, label + ': the ' + pair.item + ' bill settles once');
    assert.equal(postedFor(result, pair).length, 0, label + ': no posted Savings evidence for ' + pair.item);
    assert.equal(result.spent[pair.item], 0, label + ': nothing is tallied against ' + pair.item);
  }
}

async function servedSheet(data, item) {
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const html = page.sandbox.StackSheet.html(page.context(), 'savings:commitment:' + item);
  const terms = new Map([...html.matchAll(/<dt[^>]*>([^<]+)<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/g)]
    .map(([, label, cell]) => [label, walk(cell).text]));
  return terms.get('Spent');
}

async function proveSavingsPairDesignation() {
  // 1. Both flagged pairs, each with a matching recurring Bill: one Savings row
  //    per item, 31.25 and 48.75 (80.00), and no Bills settlement from either.
  const both = read({});
  assertSavingsOnly(both, 'flagged pairs');
  assert.deepEqual([await servedSheet(both.data, FIRST.item), await servedSheet(both.data, SECOND.item)], ['$31.25', '$48.75'],
    'the served item sheets show each payment once');

  // 2. The identical provider IDs read again (the same read, then the next day's
  //    read) give the same counts.
  const key = result => JSON.stringify([result.settled, result.evidence, result.spent]);
  assert.equal(key(read({})), key(both), 'a second read of the same rows is identical');
  const nextDay = read({ asOf: '2026-10-15' });
  assertSavingsOnly(nextDay, 'next-day replay');
  assert.deepEqual([nextDay.settled.length, nextDay.evidence.length, nextDay.spent],
    [both.settled.length, both.evidence.length, both.spent], 'replayed provider IDs change no count');

  // 3. No recurring match: the exact-tag Savings result persists.
  assertSavingsOnly(read({ billsMatch: false }), 'no recurring match');

  // 4. No tag: the ordinary matched Bill settles once, with no Savings attribution.
  assertBillsOnly(read({ tagged: false }), 'untagged');

  // 5. A tag whose link is not flagged, on a payment that also matches a recurring Bill, is "to confirm"
  //    (Grok Bot, 2026-12-02 13:55 MST): BOTH sides are held back. The Bills occurrence is not settled by it,
  //    nothing counts toward the item, and the overlap stays an unresolved item row.
  const unflagged = read({ flagged: false });
  for (const pair of PAIRS) {
    assert.equal(settledFrom(unflagged, pair).length, 0, 'unflagged: the matching Bill is not settled by the payment');
    assert.equal(unflagged.spent[pair.item], 0, 'unflagged: nothing counts toward the item');
    assert.equal(postedFor(unflagged, pair).length, 0, 'unflagged: no posted Savings evidence');
    assert.ok(unflagged.evidence.some(row => row.transactionRef === unflagged.ids.get(pair.cents) && row.state === 'unresolved'),
      'unflagged: the overlap stays an unresolved item row for the household to confirm');
  }
  assert.equal(unflagged.settled.length, 0, 'unflagged: no Bills occurrence settles from either overlap');

  // 6. The familiar display name on a different tag ID triggers neither exception.
  const lookAlike = read({ tagOf: pair => pair.tag + 100, extraTag: { id: FIRST.tag + 100, name: 'Invented item one' } });
  assertBillsOnly(lookAlike, 'same name, different ID');
}

module.exports = { proveSavingsPairDesignation };
