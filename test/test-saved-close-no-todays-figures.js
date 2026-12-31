'use strict';
// A saved close never shows today's figures as its own (bug hunt, saved
// closed-period fixes, PR 1). applyCapturedPeriodHistory overwrites a completed
// period with the figures the archive saved. A top-level field the archive does
// not keep used to survive from TODAY's rebuild, and print as the close's own
// beside saved rows it can contradict. Invented data only
// (test/fixtures/private-period-history-input.js; cycle Feb 1-14 2030).
//
//   S1 a close saved with a $30 bill, replayed under a plan that now says $45:
//      the page shows nothing for "Not confirmed paid", never today's $45
//   S2 the same rebuild's other plan-derived figures that the archive does not
//      keep (leftover, extra-debt allocation, card and purchase lines) read
//      as unavailable, not today's numbers
//   S3 an uncaptured period still publishes today's figure (control)
//   S4 the field audit: every top-level field that still comes from today's
//      rebuild is named here with a reason, so a new one fails until classified
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const test = require('node:test');
const { loadHeldStackPage } = require('./lib/budget-page-harness');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const { START, END, NEXT, input } = require('./fixtures/private-period-history-input');

let checks = 0;
const ok = (value, label, detail) => { assert.ok(value, label + (detail ? " — " + detail : "")); checks++; };
const withPlan = (raw, bill) => {
  raw.data.plan.bills = [{ id: 'invented-bill', label: 'Invented bill', frequency: 'monthly', day: 10, amount: bill,
    confidence: 'confirmed', payingAccount: 'chequing-a' }];
  return raw;
};
const at = raw => { const clean = JSON.parse(JSON.stringify(raw)); const time = clean.capturedAt; delete clean.capturedAt; return [clean, () => new Date(time)]; };

// The close is saved on Feb 16 under a $30 bill.
const closeRaw = withPlan(input({ day: '2030-02-16', kind: 'closing', periodStart: START }), 30);
delete closeRaw.kind; delete closeRaw.periodStart;
const [late, lateNow] = at(closeRaw);
const closing = History.captureClosing(late, { now: lateNow });
const record = Pg.project(closing);
const saved = record.content.publication;
ok(saved.bills.length === 1 && saved.bills[0].remaining === 30 && saved.bills[0].status === 'planned',
  'the saved close holds the $30 bill, unconfirmed');
ok(!Object.hasOwn(saved, 'unconfirmedBills') && !Object.hasOwn(saved, 'leftover'),
  'the archive does not keep unconfirmedBills or leftover');

// Today (Feb 20) the plan says the bill is $45. A payday opening is recorded.
const todayPlan = () => {
  const raw = withPlan(input({ day: '2030-02-20', kind: 'first-observed', periodStart: NEXT }), 45);
  raw.data.plan.opening.paydaySnapshot = { periodStart: NEXT, asOf: NEXT, opening: 777 };
  raw.data.plan.nextDollar = { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' };
  return raw.data.plan;
};
// One invented revolving card, so today's card lines and extra-debt target are real values.
const debts = [{ id: 'triangle', label: 'Triangle', secured: false, structure: 'Revolving', balance: 2000, rate: 21.99, payment: 250, pending: 0 }];
const view = (history) => F.recommend(todayPlan(), '2030-02-20', { debts, periods: [], ...(history ? { periodHistory: history } : {}) })
  .payPeriodViews.find(row => row.start === START && row.end === END);
const past = view([record]);
const plain = view(null);

// S3 control: an uncaptured period is today's rebuild and still says so.
ok(!plain.capturedClose && plain.unconfirmedBills === 45 && plain.unconfirmedBillsTrust === 'calculated',
  "an uncaptured completed period still publishes today's Not confirmed paid (45)");

// S1 engine fields.
ok(past.capturedClose && past.lookback === true, 'the period is a saved close');
ok(past.bills.length === 1 && past.bills[0].remaining === 30, 'its bill row is the saved $30, not today\'s $45');
ok(past.unconfirmedBills === null && past.unconfirmedBillsTrust === 'unavailable',
  "Not confirmed paid is unavailable on a saved close, not today's 45");
ok(past.totalBillsThisPeriod === saved.totalBillsThisPeriod && past.paidBills === saved.paidBills
  && past.remainingBills === saved.remainingBills, 'the saved bill totals are the close\'s own');

// S2 the other plan-derived figures the archive does not keep.
ok(past.leftover === null, "leftover is withdrawn (today's would sit beside the saved afterBills)");
ok(past.afterBills === saved.afterBills, 'the saved afterBills is the close\'s own');
ok(plain.leftover && plain.leftover.afterBills !== saved.afterBills,
  "control: today's leftover really differs from the saved afterBills, so showing it would contradict");
ok(plain.firstCard && plain.firstCard.label === 'Triangle' && plain.extraDebt.target && plain.extraDebt.target.label === 'Triangle',
  "control: today's rebuild has a first card and an extra-debt target");
ok(past.extraDebt && past.extraDebt.status === 'unavailable' && past.extraDebt.allocated === null && past.extraDebt.target === null,
  'the extra-debt allocation reads unavailable');
ok(past.firstCard === null && past.otherCards === null && past.bigPurchases === null,
  'the card and purchase lines are withdrawn');
// A figure the capture itself carries is never overwritten by the withdrawal.
const carrying = JSON.parse(JSON.stringify(record));
carrying.content.publication.leftover = { afterBills: 1.5 };
ok(view([carrying]).leftover.afterBills === 1.5, 'a key the capture carries stands');

test('the cold Stack view prints the saved bill and omits current-plan figures', async () => {
  const data = input({ day: '2030-02-20', kind: 'first-observed', periodStart: NEXT }).data;
  data.plan = todayPlan();
  data.debts = debts;
  const complete = structuredClone(record);
  complete.content.closingState = 'complete-at-capture';
  const page = await loadHeldStackPage(data, [complete]);
  assert.equal(page.status(), 'rendered');
  assert.equal(page.selectedKey(), START, 'the saved close stands in for the held plan');
  const html = page.blockHtml('waterfall');
  assert.match(html, /data-saved-close/);
  assert.match(html, /Invented bill/);
  assert.match(html, /\$30\.00/);
  assert.doesNotMatch(html, /45\.00|Not confirmed paid|Remaining bills to pay|Remaining bill reserve|data-unconfirmed-bills/);
});

// S4 the field audit. Everything on a saved close either is carried by the
// capture, is identity, is withdrawn above, or is listed here as kept on
// purpose. A new today-only field fails this until someone classifies it.
const IDENTITY = new Set(['id', 'label', 'rangeLabel', 'start', 'end', 'role', 'projected', 'lookback', 'timelineRole',
  'timelineOffset', 'evidenceState']);
const WITHDRAWN = new Set(['unconfirmedBills', 'unconfirmedBillsTrust', 'leftover', 'extraDebt', 'firstCard', 'otherCards', 'bigPurchases']);
const SET_BY_REPLAY = new Set(['budgetProgress', 'capturedClose']);
const KEPT_FROM_TODAY = {
  stackSummary: 'derived at publication, never saved; for a saved close its income lines are the record\'s own, and its bills split and surplus are withheld, never taken from today\'s rows or balance',
  spendingCycle: 'the cycle window dates, not a figure',
  spendingCycleLabel: 'the cycle window label, not a figure',
  operatingPlanNote: 'a null note on a completed period (only a current plan can be unavailable)',
  paydaySweep: 'null on a completed period: only a future period has a payday sweep',
  extraLabel: 'the static label "Extra"',
  cashNote: 'the static note "Lookback. Not today\'s balance."',
  plannedPeriodCloseReason: 'static reason text; a completed period has no planned close',
  paydayCarryoverKnown: 'the recorded payday opening observation, dated at the next payday; contradicts no saved field',
  paydayCarryover: 'same observation',
  paydayCarryoverAsOf: 'same observation',
  paydayCarryoverSource: 'same observation',
  paydayCarryoverPayday: 'the next payday date',
  plannedCostFunding: 'already unavailable for a completed period; status and reason only',
  bankCheck: 'Unavailable (not saved at close) for a completed period: a reason and no figure, never computed from today\'s balance',
};
const carried = new Set(Object.keys(saved));
const rowKeys = new Set(['householdBudget', 'income', 'bills']);
const survivors = Object.keys(past).filter(key => !IDENTITY.has(key) && !carried.has(key) && !rowKeys.has(key)
  && !WITHDRAWN.has(key) && !SET_BY_REPLAY.has(key));
const unclassified = survivors.filter(key => !Object.hasOwn(KEPT_FROM_TODAY, key));
ok(unclassified.length === 0, 'every field still from today\'s rebuild is classified: ' + unclassified.join(', '));
const stale = Object.keys(KEPT_FROM_TODAY).filter(key => !survivors.includes(key));
ok(stale.length === 0, 'every classified kept field is really present (no dead entries): ' + stale.join(', '));
ok(past.bankCheck && past.bankCheck.status === 'unavailable' && past.bankCheck.gap === null && past.bankCheck.reasonCode === 'not-saved-at-close',
  'a saved close carries no bank-check figure (Unavailable, not saved at close)');
ok(past.paydayCarryoverKnown === true && past.paydayCarryover === 777, 'the kept payday carryover observation is as recorded');
{
  // Stack Wallet A1 (Atlas blocker on 87864228): the archive keeps each income row's amount and trust, not its class. The lines are
  // read from the saved rows' own ids and names (#2742). Re-classing today's stream for the same id must not move the saved money
  // between lines, and a record without its other income keeps the total alone.
  const split = past.stackSummary && past.stackSummary.income;
  const withheld = s => ['dale', 'amanda', 'other'].every(k => s[k].amount === null && s[k].trust === 'unavailable'
    && /keeps its income total, not whose income it was/.test(s[k].reason || ''));
  ok(split && split.dale.amount === 200 && split.amanda.amount === 0 && split.other.amount === 0
    && split.total.amount === 200 && saved.incomeTotal === 200 && ['dale', 'amanda', 'other', 'total'].every(k => split[k].trust === past.incomeTrust),
    'a saved close keeps its income total and whose it was, as saved', JSON.stringify(split));
  const silent = JSON.parse(JSON.stringify(record));
  delete silent.content.publication.otherIncome;
  const total = view([silent]).stackSummary.income;
  ok(withheld(total) && total.total.amount === 200 && total.total.trust === past.incomeTrust,
    'a record that does not say keeps its total and withholds the lines', JSON.stringify(total));
  ok(plain.stackSummary.income.dale.amount === plain.incomeTotal && plain.stackSummary.income.dale.trust !== 'unavailable',
    'control: an uncaptured period publishes its split', JSON.stringify(plain.stackSummary.income));
  ok(!Object.hasOwn(saved, 'stackSummary'), 'the saved record carries no stackSummary (it is derived, never saved)');
  const reclassed = todayPlan();
  for (const row of reclassed.income || []) row.incomeClass = 'other';
  const at = history => F.recommend(JSON.parse(JSON.stringify(reclassed)), '2030-02-20',
    { debts, periods: [], ...(history ? { periodHistory: history } : {}) }).payPeriodViews.find(r => r.start === START && r.end === END);
  const again = at([record]), againPlain = at(null);
  ok(againPlain.stackSummary.income.other.amount === againPlain.incomeTotal && againPlain.stackSummary.income.dale.amount === 0,
    'control: re-classing today\'s stream as Other really moves an uncaptured period\'s split', JSON.stringify(againPlain.stackSummary.income));
  ok(again.capturedClose && JSON.stringify(again.stackSummary.income) === JSON.stringify(split),
    'but the saved close\'s split is unchanged by today\'s re-classing', JSON.stringify(again.stackSummary.income));
  // A saved close keeps its bill total, not the Stack Wallet bills split, so
  // the split and the surplus it feeds are withheld with a reason, never
  // re-derived from today's rows; its saved figures themselves are unchanged.
  const s = past.stackSummary && past.stackSummary.surplus, b = past.stackSummary && past.stackSummary.bills;
  ok(b && b.mortgage === null && b.cardMinimums === null && b.other === null && b.trust === 'unavailable'
    && /saved close keeps its total, not the split/.test(b.reason || ''),
    'a saved close publishes no Stack Wallet bills split (unavailable, saved total only)', JSON.stringify(b));
  ok(s && s.amount === null && s.terms === null && s.trust === 'unavailable' && typeof s.reason === 'string'
    && past.periodBillLoad === saved.periodBillLoad && past.incomeTotal === saved.incomeTotal,
    'so its surplus is withheld too, beside its saved income and bill total', JSON.stringify({ s, bills: past.periodBillLoad }));
}

// S5 the bill-row audit (Stack Wallet A3): every key on a saved close's bill row is the capture's own, a display key
// borrowed by id (CAPTURED_ROW_DISPLAY_KEYS: wording only), or a word derived at publication from the row's own saved
// fields and listed here. A new derived word on a bill row fails this until it is classified, and a derived word never
// enters the stored record (so no contentKey moves).
const BILL_ROW_DISPLAY = new Set(['informational', 'note']);
const BILL_ROW_DERIVED = {
  paidState: 'Paid / Not paid, derived last by Forecast.billPaidState from the saved row\'s own status and settlement',
  savedBillPaymentProven: 'the same payment proof as the saved history entry, from the selected saved row alone',
};
// Pre-existing (main): the display amount and its tag, which savedBillDisplay derives from the saved row on replay.
const BILL_ROW_FROM_SAVED = {
  movement: 'the display amount, from the saved actual or planned amount (savedBillDisplay)',
  displayAmountBasis: 'which saved amount is shown (savedBillDisplay)',
  displayAmountTrust: 'that amount\'s tag, never more certain than the saved confidence (savedBillDisplay)',
};
for (const [i, row] of past.bills.entries()) {
  const own = new Set(Object.keys(saved.bills[i] || {}));
  const extra = Object.keys(row).filter(k => !own.has(k) && !BILL_ROW_DISPLAY.has(k));
  const unclassified = extra.filter(k => !Object.hasOwn(BILL_ROW_DERIVED, k) && !Object.hasOwn(BILL_ROW_FROM_SAVED, k));
  ok(unclassified.length === 0, `saved bill row ${row.id}: every key is the capture's own, a display key or a classified derived word: ` + unclassified.join(', '));
  ok([...Object.keys(BILL_ROW_DERIVED), ...Object.keys(BILL_ROW_FROM_SAVED)].every(k => extra.includes(k)),
    `saved bill row ${row.id}: every classified key is really present (no dead entries)`);
  ok(row.paidState === F.billPaidState(saved.bills[i]), `saved bill row ${row.id}: its word is re-derived from the saved row (${row.paidState})`);
  const source = saved.bills[i];
  if (!source || source.status !== 'PAID' || source.settlement !== 'represented' || !Number.isFinite(source.actual)) {
    ok(row.savedBillPaymentProven === false, `saved bill row ${row.id}: absence of its own posted payment never gains a proof`);
  }
}
for (const stored of [closing.content.publication, saved]) {
  for (const row of stored.bills || []) {
    ok(Object.keys(BILL_ROW_DERIVED).every(k => !Object.hasOwn(row, k)), `the stored record's bill row ${row.id} carries no derived word`);
  }
}

console.log('PASS saved close never shows today\'s figures: ' + checks + ' checks');
