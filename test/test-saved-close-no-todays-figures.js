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
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../public/forecast');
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

// S1 page: the closed-period page path.
const stub = () => ({ innerHTML: '', value: '', dataset: {}, style: {}, classList: { add() {}, remove() {}, toggle() {} },
  addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, appendChild() {}, replaceChildren() {} });
const context = vm.createContext({ Forecast: F, console, setTimeout, clearTimeout, addEventListener() {},
  document: { getElementById: stub, querySelectorAll() { return []; }, addEventListener() {}, documentElement: { dataset: {}, style: {} } },
  localStorage: { getItem() { return null; }, setItem() {} }, location: { pathname: '/', search: '' } });
context.window = context; context.matchMedia = () => ({ matches: false, addEventListener() {} });
const script = name => fs.readFileSync(path.join(__dirname, '../public/' + name + '.js'), 'utf8');
vm.runInContext(script('app'), context); vm.runInContext('App.boot=()=>{};', context);
for (const name of ['bill-detail', 'stack-boot', 'stack-saved-close']) vm.runInContext(script(name), context);
// The closed-period page: the three sections the previous page's completed-period view drew (Income, Bills, Household
// budget), each from the saved-close drawing the Stack page uses.
const render = period => { context.p = period;
  return ['calendarIncomeHtml(p)', 'calendarPeriodBillsHtml(p)', 'calendarBudgetHtml(p)'].map(call => vm.runInContext(call, context)).join(' '); };
const savedHtml = render(past), plainHtml = render(plain);
ok(savedHtml.length > 0 && !/Not confirmed paid/.test(savedHtml) && !/data-unconfirmed-bills/.test(savedHtml),
  'the closed-period page prints nothing for Not confirmed paid (Grok Bot: a saved close shows nothing for it)');
ok(!/45\.00/.test(savedHtml), "today's $45.00 appears nowhere on the saved close's page");
ok(!/Remaining bills to pay|Remaining bill reserve/.test(savedHtml), 'and does not fall back to a remainder line (the H5 bug)');
ok(/30\.00/.test(savedHtml), 'the saved $30.00 bill is on the page');
ok(/data-unconfirmed-bills-trust="calculated"/.test(plainHtml) && /45\.00/.test(plainHtml),
  'control: the uncaptured period page prints today\'s 45.00');

// S4 the field audit. Everything on a saved close either is carried by the
// capture, is identity, is withdrawn above, or is listed here as kept on
// purpose. A new today-only field fails this until someone classifies it.
const IDENTITY = new Set(['id', 'label', 'rangeLabel', 'start', 'end', 'role', 'projected', 'lookback', 'timelineRole',
  'timelineOffset', 'evidenceState']);
const WITHDRAWN = new Set(['unconfirmedBills', 'unconfirmedBillsTrust', 'leftover', 'extraDebt', 'firstCard', 'otherCards', 'bigPurchases']);
const SET_BY_REPLAY = new Set(['budgetProgress', 'capturedClose']);
const KEPT_FROM_TODAY = {
  stackSummary: 'derived at publication, never saved; for a saved close its income lines, bills split and surplus are withheld (only the saved income total is kept), never taken from today\'s rows or balance',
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
  // Stack Wallet A1 (Atlas blocker on 87864228): the archive keeps each income row's amount and trust, not its class, so
  // a saved close withholds the per-person lines and keeps only its saved total. Re-classing today's stream for the same
  // id must not move the saved money between lines.
  const split = past.stackSummary && past.stackSummary.income;
  const withheld = s => ['dale', 'amanda', 'other'].every(k => s[k].amount === null && s[k].trust === 'unavailable'
    && /keeps its income total, not whose income it was/.test(s[k].reason || ''));
  ok(split && withheld(split) && split.total.amount === saved.incomeTotal && split.total.trust === past.incomeTrust,
    'a saved close keeps its income total and withholds the per-person lines', JSON.stringify(split));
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
}
for (const stored of [closing.content.publication, saved]) {
  for (const row of stored.bills || []) {
    ok(Object.keys(BILL_ROW_DERIVED).every(k => !Object.hasOwn(row, k)), `the stored record's bill row ${row.id} carries no derived word`);
  }
}

console.log('PASS saved close never shows today\'s figures: ' + checks + ' checks');
