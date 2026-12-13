'use strict';

// #1705: reuse #1746's kiln journal and add an earlier posted occurrence
// linked by Lunch Money. All expected dates and amounts come from the journal.
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const Live = require('../../scripts/live-plan');
const Memory = require('../../scripts/server-observation-memory');
const { loadStackPage } = require('../lib/budget-page-harness');
const H = require('../acceptance/harness');
const { world, date, providerId, terms } = require('./household');
const { build } = require('./habits');

const SEED = 73;
const READ_DAY = 5;
const DUE = date(3);
const PRIOR_DAY = -27;
const RECURRING_ID = '7130501';
const CENTS = terms(SEED).bill;
const ITEM_NAME = 'Invented kiln';

function read(habit, day, {
  history = true, native = false, lateOnly = false, pending = false, readDay = READ_DAY,
  complete = true, configure = () => {},
} = {}) {
  const current = build(SEED, habit, day);
  if (pending) {
    current.entries = [];
    Object.assign(current.rows[0], { pending: true, until: READ_DAY });
  }
  const earlier = build(SEED, 'bill-bills', PRIOR_DAY);
  const input = world(SEED, readDay, history ? [earlier, current] : [current]);
  const rule = input.identity.rules.find((row) => row.eventId === 'kiln');
  assert.ok(rule, 'the invented bill has an identity rule');
  rule.lunchMoneyRecurringIds = [RECURRING_ID];
  rule.lunchMoneyItemNames = [ITEM_NAME];
  if (lateOnly) rule.postingDateRule = 'due-or-up-to-two-days-after';
  if (native) rule.settlementFrom = 'lunchmoney-matched-occurrences';

  const rawTransaction = (event) => input.payload.transactions.find((row) => row.id === event.rows[0].id);
  const foundTransactions = [];
  if (history) {
    const rawPrior = rawTransaction(earlier);
    assert.ok(rawPrior && !rawPrior.is_pending, 'the prior receipt is present and posted');
    rawPrior.recurring_id = Number(RECURRING_ID);
    foundTransactions.push({ date: rawPrior.date, transactionId: rawPrior.id });
  }
  const rawCurrent = rawTransaction(current);
  if (native) {
    assert.ok(rawCurrent && !rawCurrent.is_pending, 'the native link identifies a posted debit');
    rawCurrent.recurring_id = Number(RECURRING_ID);
    foundTransactions.push({ date: rawCurrent.date, transactionId: rawCurrent.id });
  }
  input.payload.recurringItems = {
    status: 'read',
    read: {
      unexpectedPaginationEvidence: false,
      requestedWindow: { startDate: input.payload.transactionWindow.startDate, endDate: date(readDay) },
      items: [{
        providerId: RECURRING_ID,
        status: 'reviewed',
        unavailableFields: [],
        criteria: {
          startDate: '2026-08-12', endDate: null, granularity: 'month', quantity: 1,
          anchorDate: '2026-08-12', currency: 'CAD',
          plaidAccountId: String(providerId('bills')), manualAccountId: null,
        },
        matches: {
          expectedOccurrenceDates: [date(PRIOR_DAY), DUE],
          missingTransactionDates: [!history && date(PRIOR_DAY), !native && DUE].filter(Boolean),
          foundTransactions,
        },
      }],
    },
  };
  configure(input, { current: rawCurrent, prior: rawTransaction(earlier), rule });

  // The simulator's default fake transport returns an empty recurring read.
  // Pass this invented packet to the production observer with the read intact.
  const { data, report } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  assert.equal(report.observationReceipt.readyForReconciliation, true);
  assert.equal(Memory.completeTransactionCohort(data) && !Memory.planWithheld(data), complete,
    'the fixture has the expected transaction coverage');
  const candidates = report.representedEventCandidates.filter((row) => row.id === 'kiln' && row.date === DUE);
  if (!complete) return { candidates };
  const packet = data.liveOverlay.currentPeriodActuals;
  const links = packet.representedActuals.filter((row) => row.id === 'kiln');
  if (history) {
    const prior = links.filter((row) => row.date === date(PRIOR_DAY));
    assert.deepEqual(prior.map((row) => [row.postedOn, Math.round(row.actual * 100), row.paidTie]),
      [[date(PRIOR_DAY), CENTS, true]], 'the same bill has one earlier tied posted receipt');
  }

  const advice = Forecast.recommend(data.plan, data.meta.asOf, Forecast.budgetRecommendInputs(data));
  const active = advice.payPeriodViews.find((row) => row.role === 'active');
  const bill = active.bills.find((row) => row.id === 'kiln' && row.date === DUE);
  assert.ok(bill, 'the active Forecast keeps the scheduled occurrence');
  const settlements = links.filter((row) => row.date === DUE);
  return { bill, settlements, candidates, rawCurrent, packet, data };
}

function expectUnsettled(result, label) {
  assert.deepEqual(result.candidates, [], label + ' produces no posted settlement candidate');
  assert.deepEqual(result.settlements, [], label + ' produces no posted settlement link');
  assert.equal(result.bill.stackBillPaid, false, label + ' leaves the bill unpaid');
  assert.equal(Math.round(result.bill.remaining * 100), CENTS, label + ' leaves the full amount due');
}

function expectSettled(result, postingDay, label) {
  assert.deepEqual(result.candidates.map((row) => row.postingDate), [date(postingDay)],
    label + ' produces one candidate for the original due date');
  assert.deepEqual(result.settlements.map((row) => [row.postedOn, Math.round(row.actual * 100)]),
    [[date(postingDay), CENTS]], label + ' produces one link for the journal amount');
  assert.equal(result.bill.stackBillPaid, true, label + ' marks the bill paid');
  assert.equal(Math.round(result.bill.remaining * 100), 0, label + ' leaves no amount due');
}

async function proveBillOffDueDateEvidence() {
  expectSettled(read('bill-bills', 3), 3, 'due-day control');
  await proveLinkedPaydayBill();
  await proveRecurringTransport();
  proveAnnualFeeEvidence();

  for (const [habit, day] of [
    ['bill-due-early-2', 1], ['bill-due-early-1', 2], ['bill-due-late-1', 4], ['bill-due-late-2', 5],
  ]) {
    expectSettled(read(habit, day), day, habit + ' with an earlier tied receipt');
  }
  expectSettled(read('bill-due-early-2', 1, { readDay: 1 }), 1, 'early posting before the original due day');

  const renamed = read('bill-due-early-2', 1, { configure(_input, { current }) {
    current.payee = 'Invented renamed payment';
  } });
  expectSettled(renamed, 1, 'the original bank description survives a displayed-payee rename');
  await checkServedRow(renamed, true);

  const late = read('bill-due-late-1', 4, { lateOnly: true });
  expectSettled(late, 4, 'same late debit with the incumbent late-only option');
  assert.equal(late.candidates[0].postingDateRelation, 'late-within-two-days');
  expectUnsettled(read('bill-due-early-2', 1, { lateOnly: true }), 'early debit under the late-only option');
  expectUnsettled(read('bill-renamed', 4, { lateOnly: true }), 'wrong payee inside an admitted window');
  expectUnsettled(read('bill-weekly', 4, { lateOnly: true }), 'wrong account inside an admitted window');
  expectUnsettled(read('bill-late', 7, { lateOnly: true, readDay: 7 }), 'debit more than two days later');
  expectUnsettled(read('bill-renamed', 4), 'wrong original bank description');
  expectUnsettled(read('bill-weekly', 4), 'wrong account with matching history');
  expectUnsettled(read('bill-late', 7, { readDay: 7 }), 'default admission beyond two days');
  expectUnsettled(read('bill-early', 0), 'default admission more than two days early');
  const noHistory = read('bill-due-late-1', 4, { history: false });
  expectUnsettled(noHistory, 'unlinked debit without earlier posts');
  await checkServedRow(noHistory, false);

  const native = read('bill-late', 7, { history: false, native: true, readDay: 7 });
  expectSettled(native, 7, 'native recurring link beyond two days without earlier posts');
  assert.equal(native.settlements[0].occurrenceLink, 'provider-matched');

  expectSettled(read('bill-renamed', 4, { history: false, configure(_input, { current }) {
    current.notes = 'bill paid: ' + ITEM_NAME;
  } }), 4, 'exact approved paid note without earlier posts');
  expectUnsettled(read('bill-renamed', 4, { history: false, configure(_input, { current }) {
    current.notes = 'item: ' + ITEM_NAME;
  } }), 'generic item note without earlier posts');
  expectUnsettled(read('bill-weekly', 4, { history: false, configure(_input, { current }) {
    current.notes = 'bill paid: ' + ITEM_NAME;
  } }), 'exact paid note on the wrong account');

  const pending = read('bill-due-late-1', 4, { pending: true, readDay: 4 });
  assert.equal(pending.rawCurrent.is_pending, true);
  expectUnsettled(pending, 'visible pending debit');
  const disappeared = read('bill-due-late-1', 4, { pending: true });
  assert.equal(disappeared.rawCurrent, undefined);
  expectUnsettled(disappeared, 'disappearing pending debit');

  for (const [label, fields] of [
    ['transfer', { kind: 'transfer' }], ['card payment', { kind: 'card-payment' }],
    ['e-transfer', { original_name: 'INTERAC E-TRANSFER SENT', notes: 'bill paid: ' + ITEM_NAME }],
    ['refund', { amount: (-CENTS / 100).toFixed(2) }], ['above-range debit', { amount: (2 * CENTS / 100).toFixed(2) }],
  ]) {
    expectUnsettled(read('bill-due-late-1', 4, { configure(_input, { current }) {
      Object.assign(current, fields);
    } }), label);
  }
  expectUnsettled(read('bill-due-late-1', 4, { configure(_input, { current, prior }) {
    current.original_name = prior.original_name = 'PAYPAL MSP';
  } }), 'processor-only bank description');
  expectUnsettled(read('bill-due-late-1', 4, { configure(input, { current }) {
    input.payload.transactions.push({ ...current, id: 7130510, date: date(5) });
  } }), 'two eligible posted candidates for one occurrence');
  expectUnsettled(read('bill-due-late-1', 4, { configure(input, { current }) {
    input.payload.transactions.push({ ...current, id: 7130510, date: DUE });
  } }), 'off-day candidate competing with an ordinary due-day debit');
  expectSettled(read('bill-due-late-1', 4, { configure(input, { current }) {
    const nativeId = 7130510;
    input.payload.transactions.push({ ...current, id: nativeId, date: DUE, recurring_id: Number(RECURRING_ID) });
    const matches = input.payload.recurringItems.read.items[0].matches;
    matches.foundTransactions.push({ date: DUE, transactionId: nativeId });
    matches.missingTransactionDates = [];
  } }), 3, 'a due-day provider link keeps its authority beside an off-day lookalike');
  const duplicate = read('bill-due-late-1', 4, { complete: false, configure(input, { current }) {
    input.payload.transactions.push({ ...current, date: date(5) });
  } });
  assert.deepEqual(duplicate.candidates, [], 'a duplicate provider row ID is not one unique posted debit');
  expectUnsettled(read('bill-due-late-1', 4, { configure(input) {
    const kiln = input.data.plan.bills.find((bill) => bill.id === 'kiln');
    input.data.plan.bills.push({ ...kiln, day: 14 });
  } }), 'overlapping windows for neighbouring occurrences');

  const competing = read('bill-due-late-1', 4, { configure(input, { prior, rule }) {
    const kiln = input.data.plan.bills.find((bill) => bill.id === 'kiln');
    const recurringId = 7130502;
    const priorId = 7130511;
    input.data.plan.bills.push({ ...kiln, id: 'glaze', label: 'Invented glaze', day: 14 });
    input.identity.rules.push({ ...rule, eventId: 'glaze', lunchMoneyRecurringIds: [recurringId], lunchMoneyItemNames: [] });
    input.payload.transactions.push({ ...prior, id: priorId, recurring_id: recurringId, date: '2026-09-14' });
    const items = input.payload.recurringItems.read.items;
    items.push({ ...items[0], providerId: recurringId, matches: {
      expectedOccurrenceDates: ['2026-09-14', date(5)], missingTransactionDates: [date(5)],
      foundTransactions: [{ date: '2026-09-14', transactionId: priorId }],
    } });
  } });
  expectUnsettled(competing, 'a debit that fits two bills');
  assert.ok(competing.packet.representedActuals.some(row => row.id === 'glaze' && row.date === '2026-09-14'),
    'the competing bill has its own earlier linked receipt');
  assert.ok(!competing.packet.representedActuals.some(row => row.id === 'glaze' && row.date === date(5)),
    'neither competing bill can claim the debit');
}

function annualReading(change = {}, { extra = [], bill = {}, rule = {}, day = 8, alternate = null } = {}) {
  const rows = change === null ? [] : [{ id: 74011, key: 'card', when: 6, sync: 6, cents: 12000,
    payee: 'ANNUAL FEE', label: 'Other bank fees', raw: { recurring_id: 74021 }, ...change }, ...extra];
  const entries = rows.filter(row => !row.pending).map(row => ({ key: row.key, cents: row.cents, day: row.when, id: row.id }));
  const input = world(73, day, [{ start: 6, rows, entries }]);
  if (bill) {
    input.data.plan.bills.push({ id: 'issuer', label: 'Invented card fee', amount: 120, jointCash: false,
      payingAccount: 'travelvisa', frequency: 'yearly', firstDue: date(6), day: 15, month: 10,
      savingsGoal: false, confidence: 'confirmed', ...bill });
    input.identity.rules.push({ eventId: 'issuer', direction: 'debit', atlasAccountId: 'travelvisa',
      payeePattern: 'ANNUAL FEE', lunchMoneyRecurringIds: ['74021'], lunchMoneyItemNames: ['Blue card fee'], ...rule });
  }
  if (alternate) input.identity.rules.push({ eventId: 'issuer', direction: 'debit', atlasAccountId: 'travelvisa',
    payeePattern: alternate });
  const { data } = Live.fromObservation(input);
  assert.equal(data.liveOverlay.applied, true);
  const result = Forecast.recommend(data.plan, date(day), Forecast.budgetRecommendInputs(data));
  const view = result.payPeriodViews.find(row => row.role === 'active');
  const card = view.stackSummary.credit.lines.find(line => line.id === 'travelvisa');
  return { cardSpent: card.spent.amount, paidBack: card.paidBack.amount,
    matchedFee: data.liveOverlay.currentPeriodActuals.transactions.some(tx => !!tx.annualFeeReversalOf),
    fee: view.bills.find(row => row.id === 'issuer'), surplus: view.stackSummary.surplus.amount,
    other: view.householdBudget.find(row => row.id === 'other-spending')?.spent,
    available: view.fromTodayFunding?.availableNow, reserve: result.cardPurchaseCoverage?.reservedCash };
}

function proveAnnualFeeEvidence() {
  const control = annualReading(null, { bill: null });
  const cents = (before, after) => Math.round((before - after) * 100);
  // One 120 fee, with either the exact recurring link or a bill-identifying
  // note. The cash to repay the card stays reserved exactly once.
  for (const charge of [{}, { raw: {}, notes: 'bill paid: Blue card fee' }, { raw: {}, notes: 'item: Blue card fee' }]) {
    const result = annualReading(charge);
    assert.equal(result.fee.stackBillPaid, true);
    assert.equal(result.fee.remaining, 0);
    assert.equal(result.other, 0);
    assert.equal(cents(control.surplus, result.surplus), 12000);
    assert.equal(cents(control.available, result.available), 12000);
    assert.equal(cents(result.reserve, control.reserve), 12000);
  }
  // An unassigned charge belongs in Other spending. The plan stays
  // protected independently until the ledger connects the two.
  for (const [name, change, spent] of [
    ['no link', { raw: {} }, 120], ['another link', { raw: { recurring_id: 74022 } }, 120],
    ['conflicting note', { notes: 'item: Another bill' }, 120], ['wrong card', { key: 'second' }, 120],
    ['wrong merchant', { payee: 'Invented shop' }, 120], ['pending', { pending: true }, 0],
    ['raised fee', { cents: 12900 }, 129], ['partial fee', { cents: 6000 }, 60],
  ]) {
    const result = annualReading(change);
    assert.equal(result.fee.stackBillPaid, false, name);
    assert.equal(result.fee.remaining, 120, name);
    assert.equal(result.other, spent, name);
    assert.equal(cents(control.surplus, result.surplus), 12000 + spent * 100, name);
  }
  assert.equal(annualReading({}, { bill: { payingAccount: 'chequing-a', jointCash: true } }).fee.remaining, 120,
    'a card debit cannot settle a fee assigned to cash');
  assert.equal(annualReading({ raw: {} }, { rule: { lunchMoneyRecurringIds: [] } }).fee.remaining, 120,
    'an exact generic merchant rule alone cannot identify an issuer fee');
  const repayment = [
    { id: 74013, key: 'bills', when: 17, sync: 17, cents: 12000, payee: 'AA123 TFR-TO C/C', label: 'Uncategorised' },
    { id: 74014, key: 'card', when: 17, sync: 17, cents: -12000, payee: 'PAYMENT - THANK YOU', label: 'Uncategorised' },
  ];
  const before = annualReading({}, { day: 18 });
  const after = annualReading({}, { extra: repayment, day: 18 });
  assert.equal(after.other, 0, 'repayment with both sides posted is not another purchase');
  assert.equal(after.surplus, before.surplus);
  assert.equal(cents(before.reserve, after.reserve), 12000);
  const rival = { id: 74012, key: 'card', cents: 12000, payee: 'ANNUAL FEE', when: 6, sync: 6, label: 'Other bank fees' };
  assert.equal(annualReading({}, { extra: [rival] }).fee.remaining, 120, 'a competing debit prevents a unique claim');
  // A reversal corrects only the original card reserve. It doesn't
  // prove another bill is due, a cash payment or an unrelated refund.
  const reversal = (changes = {}) => ({
    id: 74015, key: 'card', when: 7, sync: 7, cents: -12000,
    payee: 'ANNUAL FEE REVERSAL', label: 'Other bank fees',
    raw: { original_name: 'ANNUAL FEE REVERSAL' }, ...changes,
  });
  for (const reversed of [12000, 6000, 1]) {
    const reading = annualReading({}, { extra: [reversal({ cents: -reversed })] });
    assert.equal(cents(reading.reserve, control.reserve), 12000 - reversed, 'only remaining fee stays reserved');
    assert.equal(reading.fee.stackBillPaid, true);
    assert.equal(reading.fee.remaining, 0);
    assert.equal(reading.other, 0);
    assert.equal(reading.matchedFee, true);
    assert.equal(cents(reading.cardSpent, control.cardSpent), 12000 - reversed);
    assert.equal(cents(control.available, reading.available), 12000 - reversed);
    assert.equal(cents(control.surplus, reading.surplus), 12000, 'scheduled fee and unrelated minimum stay unchanged');
    assert.equal(reading.paidBack, control.paidBack);
  }
  const held = annualReading({});
  const anotherFee = { ...rival, when: 5, sync: 5, payee: 'ANNUAL FEE', raw: { recurring_id: 74021 } };
  for (const [name, credit, extras = []] of [
    ['ordinary credit', reversal({ payee: 'Shop credit', raw: { original_name: 'CREDIT' } })],
    ['manual account', reversal({ raw: { original_name: 'ANNUAL FEE REVERSAL',
      plaid_account_id: null, manual_account_id: providerId('card') } })],
    ['generic account', reversal({ raw: { original_name: 'ANNUAL FEE REVERSAL',
      plaid_account_id: null, account_id: providerId('card') } })],
    ['manual import', reversal({ raw: { original_name: 'ANNUAL FEE REVERSAL', source: 'manual' } })],
    ['payee alone', reversal({ raw: { original_name: 'REFUND' } })],
    ['merchant descriptor', reversal({ raw: { original_name: 'SHOP ANNUAL FEE REVERSAL' } })],
    ['wrong card', reversal({ key: 'second' })],
    ['earlier', reversal({ when: 5, sync: 5 })],
    ['same date', reversal({ when: 6, sync: 6 })],
    ['above fee', reversal({ cents: -13000 })],
    ['two credits', reversal(), [reversal({ id: 74016 })]],
    ['two possible fees', reversal(), [anotherFee]],
  ]) {
    const before = extras.length && extras[0] === anotherFee ? annualReading({}, { extra: extras }) : held;
    const after = annualReading({}, { extra: [...extras, credit] });
    assert.equal(after.matchedFee, false, name);
    assert.equal(after.reserve, before.reserve, name + ' cannot release an annual fee reserve');
  }
  assert.equal(annualReading({}, { extra: [reversal({ pending: true })] }).matchedFee, false);
  assert.equal(annualReading({}, { bill: null, extra: [reversal()] }).matchedFee, false);
  // A payment has already covered the first 2.11 shop and 117.89
  // of the fee. Only the final 2.11 is still reserved for this fee.
  const later = reversal({ when: 18, sync: 18 });
  const repaid = annualReading({}, { day: 19, extra: repayment });
  for (const extra of [[...repayment, later], [later, ...repayment]]) {
    const net = annualReading({}, { day: 19, extra });
    assert.equal(cents(repaid.reserve, net.reserve), 211, 'do not move a prior repayment onto the next shop');
  }
  const fullyPaid = repayment.map(row => ({ ...row, cents: Math.sign(row.cents) * 12211 }));
  const paidOnly = annualReading({}, { day: 19, extra: fullyPaid });
  const returnedAfterPay = annualReading({}, { day: 19, extra: [...fullyPaid, later] });
  assert.equal(returnedAfterPay.reserve, paidOnly.reserve, 'no reserve to release after full repayment');
  const linkedRival = { ...rival, raw: { recurring_id: 74021 } };
  assert.equal(annualReading({}, { extra: [linkedRival], rule: { settlesWhen: 'amount-at-least' } }).fee.remaining, 120,
    'two linked charges cannot be settled by choosing the first one');
  assert.equal(annualReading({}, { alternate: 'Invented shop' }).fee.remaining, 0,
    'an unrelated alternative merchant rule is not a competing charge');
  assert.equal(annualReading({ payee: 'Invented cinema', raw: {} }, { rule: { payeePattern: 'Invented cinema' } })
    .fee.stackBillPaid, true, 'a distinct yearly subscription keeps its own rule');
}

async function proveRecurringTransport() {
  // Exercise the actual raw provider shape on both sides of the boundary.
  // The recurring-items endpoint is unpaginated, unlike transactions.
  const { fetchPayload } = require('./transport');
  for (const [day, due, posted] of [[13, 14, 13], [14, 14, 13], [14, 13, 14], [13, 11, 10], [13, 11, 12]]) {
    const row = { id: 77602, key: 'bills', label: 'Telephone', cents: 5800,
      payee: 'Invented phone', when: posted, sync: posted };
    const input = world(73, day, [{ start: posted, rows: [row],
      entries: [{ id: row.id, key: row.key, cents: row.cents, day: posted }] }]);
    const tx = input.payload.transactions.find(t => t.id === row.id);
    tx.recurring_id = 77601;
    const bill = { id: 'phone', label: 'Invented phone', amount: 58,
      payingAccount: 'chequing-a', frequency: 'monthly', day: Number(date(due).slice(8)), confidence: 'confirmed' };
    input.data.plan.bills.push(bill);
    input.identity.rules.push({ eventId: bill.id, direction: 'debit', atlasAccountId: bill.payingAccount,
      payeePattern: row.payee, lunchMoneyRecurringIds: [String(tx.recurring_id)] });
    const anchor = '2026-08-' + date(due).slice(8);
    const item = { id: tx.recurring_id, status: 'reviewed', description: row.payee,
      transaction_criteria: { start_date: anchor, end_date: null, granularity: 'month', quantity: 1, anchor_date: anchor,
        currency: 'cad', payee: tx.payee, amount: tx.amount, plaid_account_id: tx.plaid_account_id, manual_account_id: null },
      overrides: {}, matches: { expected_occurrence_dates: [date(due)], missing_transaction_dates: [],
        found_transactions: [{ date: tx.date, transaction_id: tx.id }] },
      created_by: 1, created_at: '2026-08-01T00:00:00Z', updated_at: '2026-10-20T13:00:00Z', source: 'manual' };
    for (const [unexpected, priceConflict] of [[false, false], [true, false], [false, true]]) {
      const reviewed = priceConflict ? { ...item, transaction_criteria: { ...item.transaction_criteria, amount: '98.00' } } : item;
      const reply = { recurring_items: [reviewed], ...(unexpected ? { has_more: false } : {}) };
      const payload = await fetchPayload(input.payload, day, null, input.previousWeekly, 120, reply);
      assert.equal(payload.recurringItems.read.unexpectedPaginationEvidence, unexpected);
      const observed = Live.fromObservation({ ...input, payload });
      const linked = observed.data.liveOverlay.currentPeriodActuals.representedActuals.filter(r => r.id === 'phone');
      assert.deepEqual(linked.map(r => [r.date, r.postedOn, r.actual, r.occurrenceLink]),
        unexpected || priceConflict ? [] : [[date(due), date(posted), 58, 'provider-matched']]);
    }
  }
}

async function proveLinkedPaydayBill() {
  const before = '2026-10-22', payday = '2026-10-23', item = 70441, amount = 58, debit = 70401;
  function phone(asOf, due, postedOn, edit = () => {}) {
    const w = H.baseWorld(asOf);
    const pay = (id, date) => H.lm({ id, date, amount: -1400, category: 'Payroll',
      account: 'chequing-a', payee: 'Invented employer' });
    w.bills = [{ id: 'phone', label: 'Invented phone', payee: 'Invented phone', frequency: 'monthly',
      day: Number(due.slice(8)), amount, payingAccount: 'chequing-a', confidence: 'confirmed', rule: { lunchMoneyRecurringIds: [item] } }];
    const transaction = H.lm({ id: debit, date: postedOn, amount, category: 'Uncategorised',
      account: 'chequing-a', payee: 'Invented phone', raw: { recurring_id: item, original_name: 'Invented phone' } });
    w.transactions = [pay(70402, '2026-10-09'), transaction, ...(asOf >= payday ? [pay(70403, payday)] : [])];
    // The bill already left bank cash. Compared to a recategorization it
    // never changes the observed cash; the pay period's obligation changes.
    const bills = w.accounts.find(row => row.id === 'chequing-a');
    bills.value = 2000 - amount + (asOf >= payday ? 1400 : 0);
    const matches = { expectedOccurrenceDates: [due], missingTransactionDates: [],
      foundTransactions: [{ date: postedOn, transactionId: debit }] };
    const recurring = { providerId: String(item), status: 'reviewed', unavailableFields: [], criteria: {
      startDate: '2026-08-' + due.slice(8), endDate: null, granularity: 'month', quantity: 1,
      anchorDate: '2026-08-' + due.slice(8), currency: 'CAD', amount: '58.00', plaidAccountId: String(bills.providerId), manualAccountId: null,
    }, matches };
    w.recurringItems = { status: 'read', read: { unexpectedPaginationEvidence: false,
      requestedWindow: { startDate: w.windowStart, endDate: asOf }, items: [recurring] } };
    edit(w, transaction, matches);
    H.productionOpening(w);
    const { data } = Live.fromObservation({ data: H.canonicalOf(w, H.planOf(w)), payload: H.rawPayload(w),
      accountMap: H.accountMapOf(w), identity: H.identityOf(w) });
    const packet = data.liveOverlay.currentPeriodActuals;
    const advice = Forecast.recommend(data.plan, asOf, Forecast.budgetRecommendInputs(data));
    const view = start => advice.payPeriodViews.find(period => period.start === start);
    const bill = view(due === payday ? payday : '2026-10-09').bills.find(row => row.id === 'phone');
    return { data, packet, advice, view, bill };
  }
  for (const [asOf, due, postedOn] of [[before, payday, before], [payday, payday, before],
    [payday, payday, '2026-10-20'], [payday, before, payday],
    ['2026-10-19', '2026-10-20', '2026-10-19'], [before, '2026-10-20', '2026-10-21'],
    [before, '2026-10-19', before]]) {
    const result = phone(asOf, due, postedOn);
    assert.deepEqual(result.packet.representedActuals.filter(row => row.id === 'phone')
      .map(row => [row.date, row.postedOn, row.actual, row.occurrenceLink]), [[due, postedOn, amount, 'provider-matched']]);
    assert.equal(result.bill.status, 'PAID');
    assert.equal(result.bill.remaining, 0);
    assert.equal(result.bill.date, due);
    const posting = result.view(postedOn === payday ? payday : '2026-10-09');
    assert.equal(posting.householdBudget.some(row => row.id === 'other-spending' && row.spent > 0), false);
    assert.equal(result.advice.sim.events.some(row => row.id === 'phone' && row.date === due), false);
    const live = result.view(asOf === payday ? payday : '2026-10-09');
    const cash = 2000 - amount + 500 + (asOf === payday ? 1400 : 0);
    assert.equal(live.fromTodayFunding.currentCash, cash);
    assert.equal(live.fromTodayFunding.availableNow, cash - 400, 'bank balance minus household hold with no second charge');
    assert.equal(live.stackSummary.cashAssessment.closing, cash - 400);
    assert.equal(result.view(due === payday ? payday : '2026-10-09').periodBillLoad, amount);
  }
  for (const [label, edit] of [
    ['identifier alone', (w, tx) => { delete w.recurringItems; delete tx.original_name; }],
    ['no identity link', (w, tx) => { delete w.recurringItems; delete tx.recurring_id; }],
    ['competing earlier debit', (w, tx) => { delete w.recurringItems; w.transactions.push({ ...tx, id: 70408 }); }],
    ['unreadable competing amount', (w, tx) => { w.transactions.push({ ...tx, id: 70408, amount: '' }); }],
    ['unreadable competing row link', (w, tx) => { delete w.recurringItems; w.transactions.push({ ...tx, id: 70408, amount: '' }); }],
    ['competing direct link', (w, tx) => { delete w.recurringItems; w.transactions.push({ ...tx, id: 70408, date: payday }); }],
    ['part payment', (w, tx) => { delete w.recurringItems; tx.amount = '25'; }],
    ['competing second part', (w, tx) => { delete w.recurringItems; w.transactions.push({ ...tx, id: 70408, amount: '4' }); }],
    ['reused ID', (w, tx) => { delete w.recurringItems; w.transactions.push({ ...tx, is_pending: null, amount: '2' }); }],
    ['partial merchant name', (w, tx) => { delete w.recurringItems; tx.original_name = 'Invented phone accessory'; }],
    ['generic processor', (w, tx) => { delete w.recurringItems; tx.original_name = 'STRIPE'; }],
    ['different recurring item', (w, tx) => { delete w.recurringItems; tx.recurring_id = 77777; }],
    ['no row link', (_w, tx) => { delete tx.recurring_id; }],
    ['unmatched occurrence', (_w, _tx, matches) => { matches.missingTransactionDates = [payday]; }],
    ['stale inventory', w => { w.recurringItems.read.requestedWindow.endDate = '2026-10-20'; }],
    ['wrong provider account', w => { w.recurringItems.read.items[0].criteria.plaidAccountId = '70555'; }],
    ['wrong currency', w => { w.recurringItems.read.items[0].criteria.currency = 'USD'; }],
    ['wrong cadence', w => { w.recurringItems.read.items[0].criteria.quantity = 2; }],
    ['expired item', w => { w.recurringItems.read.items[0].criteria.endDate = '2026-10-20'; }],
    ['ambiguous provider link', (_w, _tx, matches) => { matches.foundTransactions.push({ ...matches.foundTransactions[0] }); }],
    ['missing bank description', (_w, tx) => { delete tx.original_name; }],
    ['wrong merchant', (_w, tx) => { tx.original_name = 'Invented florist'; }],
    ['processor only', (_w, tx) => { tx.original_name = 'PAYPAL MSP'; }],
    ['wrong amount', (_w, tx) => { tx.amount = '60'; }],
    ['wrong account', (w, tx) => { tx.plaid_account_id = w.accounts.find(row => row.id === 'chequing-b').providerId; }],
    ['pending posting', (_w, tx) => { tx.is_pending = true; }],
    ['competing due-day debit', (w, tx) => { w.transactions.push({ ...tx, id: 70404, date: payday }); }],
  ]) {
    const held = phone(payday, payday, before, edit);
    assert.equal(held.bill.status === 'PAID', false, label);
    assert.equal(held.bill.remaining, amount, label);
    assert.equal(held.packet.representedActuals.some(row => row.id === 'phone'), false, label);
  }
  // One 58 debit already left Bills. The 400 spending allocation is the
  // only remaining hold. A second reservation would leave 1,984.
  const dueDay = '2026-10-20';
  for (const posted of ['2026-10-18', before]) {
    const direct = phone(before, dueDay, posted, w => { delete w.recurringItems; });
    const current = direct.view('2026-10-09');
    assert.equal(direct.bill.status, 'PAID');
    assert.equal(direct.bill.date, dueDay);
    assert.equal(current.periodBillLoad, 58);
    assert.equal(current.stackSummary.surplus.amount, 1400 - 400 - 58);
    assert.equal(current.fromTodayFunding.availableNow, 2000 - 58 + 500 - 400);
    assert.equal(current.stackSummary.cashAssessment.closing, 2042);
    assert.deepEqual(direct.packet.representedActuals.filter(row => row.id === 'phone')
      .map(row => [row.date, row.postedOn]), [[dueDay, posted]]);
  }
  for (const native of [true, false]) {
    const days = native ? 3 : 2;
    for (const missingDay of [0, 1, days + 1]) {
      const result = phone(before, dueDay, before, w => {
        if (!native) delete w.recurringItems;
        w.windowStart = '2026-10-' + (20 - days + missingDay);
        w.transactions = w.transactions.filter(tx => tx.date >= w.windowStart);
      });
      assert.equal(result.bill.remaining, missingDay ? 58 : 0, 'check the whole competing debit window');
    }
  }
  for (const [label, edit] of [
    ['no ledger link', (w, tx) => { delete w.recurringItems; delete tx.recurring_id; }],
    ['wrong reviewed amount', w => { w.recurringItems.read.items[0].criteria.amount = '98.00'; }],
    ['unconfirmed recurring inventory', w => { w.recurringItems.status = 'unavailable'; }],
    ['inventory starts after due date', w => { w.recurringItems.read.requestedWindow.startDate = before; }],
    ['incomplete item', w => { w.recurringItems.read.items[0].unavailableFields.push('criteria.amount'); }],
    ['two debits', (w, tx) => { w.transactions.push({ ...tx, id: 70406, date: '2026-10-21' }); }],
    ['part payment', (_w, tx) => { tx.amount = '29'; }],
    ['conflicting item', (_w, tx) => { tx.notes = 'item: invented heating'; }],
    ['still pending', (_w, tx) => { tx.is_pending = true; }],
  ]) {
    const held = phone(before, dueDay, before, edit);
    assert.equal(held.bill.status === 'PAID', false, label);
    assert.equal(held.bill.remaining, 58, label);
    assert.equal(held.packet.representedActuals.some(row => row.id === 'phone'), false, label);
  }
  const historicReceipt = phone(payday, payday, before, (w, tx, matches) => {
    w.transactions.push({ ...tx, id: 70405, date: '2026-09-23' });
    matches.expectedOccurrenceDates.push('2026-09-23');
    matches.foundTransactions.push({ date: '2026-09-23', transactionId: 70405 });
  });
  assert.equal(historicReceipt.bill.status, 'PAID', 'a unique residual match survives an older same-day receipt');
  const left = phone(payday, payday, before, (w, tx) => { delete w.recurringItems; delete tx.recurring_id; });
  const right = phone(payday, payday, before);
  const outside = phone(payday, payday, '2026-10-20', w => { delete w.recurringItems; });
  assert.equal(outside.bill.remaining, amount, 'a row link without a provider occurrence stays in the two-day window');
  assert.equal(right.view(payday).fromTodayFunding.availableNow - left.view(payday).fromTodayFunding.availableNow, amount);
  for (const [due, postedOn] of [[payday, before], [before, payday], [payday, '2026-10-21']]) {
    const direct = phone(payday, due, postedOn, w => { delete w.recurringItems; });
    assert.equal(direct.bill.status, 'PAID');
    assert.equal(direct.bill.remaining, 0);
    assert.deepEqual(direct.packet.representedActuals.filter(row => row.id === 'phone')
      .map(row => [row.date, row.postedOn, row.actual, row.occurrenceLink]), [[due, postedOn, amount, undefined]]);
    assert.equal(direct.view(payday).fromTodayFunding.availableNow, right.view(payday).fromTodayFunding.availableNow);
  }
}

async function checkServedRow(result, paid) {
  const page = await loadStackPage({ data: result.data });
  assert.equal(page.status(), 'rendered');
  const html = page.blockHtml('cards');
  const at = html.indexOf('data-stack-sheet="bill:kiln@' + DUE + '"');
  assert.ok(at >= 0, 'Stack draws the original occurrence');
  const row = html.slice(html.lastIndexOf('<li', at), html.indexOf('</li>', at));
  assert.equal(/class="sc-check"[^>]*aria-label="Paid"/.test(row), paid);
}

module.exports = { proveBillOffDueDateEvidence };

if (require.main === module) {
  proveBillOffDueDateEvidence().then(
    () => console.log('Off-due-date bill settlement and negative controls passed.'),
    (error) => { console.error(error); process.exitCode = 1; }
  );
}
