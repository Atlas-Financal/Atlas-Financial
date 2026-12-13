'use strict';

// #2491 (Dot's FINISH, #2307 7666143169): a bill paid a day before or after a payday settles the occurrence it was due for,
// once, when the posted debit carries its own native recurring ID, exactly the rule's single configured and uniquely owned
// recurring ID. No earlier receipt or item read is needed to re-prove that link; nothing else widens the match (never the
// payee, the category or the amount alone). Invented data only: pay 2,150 every second Friday into Bills from Fri 2026-10-09;
// phone 58 due on the 23rd (a payday), water 64 due on the 22nd (the last day of the pay period before it), rent 1,350 on
// the 1st, Budget 400 per pay period. The hand journal below is the only expected value.
const assert = require('node:assert/strict');
const H = require('../acceptance/harness');
const { loadStackPage } = require('../lib/budget-page-harness');

const EPOCH = Date.UTC(2026, 9, 9);
const date = (offset) => new Date(EPOCH + offset * 86400000).toISOString().slice(0, 10);
const PHONE_ID = '7210601';
const WATER_ID = '7210602';
const OPENING = 200000;   // the Bills account on 2026-10-08, in cents
const PAY = 215000;
const RENT = 135000;

// Hand figures (cents): period 1 is Oct 9-22 and period 2 Oct 23-Nov 5. Surplus is payday income less that period's
// scheduled bills less the Budget hold of 400.
const SURPLUS = { first: 215000 - 6400 - 40000, second: 215000 - 5800 - 135000 - 40000 };

function bills(rules = {}) {
  const rule = (id, extra) => ({ lunchMoneyRecurringIds: [id], ...extra });
  return [
    { id: 'rent', label: 'Invented rent', amount: 1350, frequency: 'monthly', day: 1, payee: 'Invented landlord' },
    { id: 'water', label: 'Invented water', amount: 64, frequency: 'monthly', day: 22, payee: 'Invented water works',
      rule: rule(WATER_ID, rules.water) },
    { id: 'phone', label: 'Invented phone', amount: 58, frequency: 'monthly', day: 23, payee: 'Invented phone co',
      rule: rule(PHONE_ID, rules.phone) },
  ];
}

// The journal: posted rows on the Bills account (cents; positive leaves the account). `row` is the bill debit under test.
function serve({ readDay, row, rules, extraRows = [], configure = () => {} }) {
  const w = H.baseWorld(date(readDay));
  w.bills = bills(rules);
  w.income = [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: '2026-10-09', amount: 2150, confidence: 'confirmed' }];
  w.budget = [
    { id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 300, confidence: 'confirmed', from: ['Groceries'] },
    { id: 'restaurants', label: 'Restaurants', class: 'discretionary', plannedPayday: 100, confidence: 'confirmed', from: ['Restaurants'] },
  ];
  const journal = [
    { when: 0, cents: -PAY, payee: 'Invented employer', category: 'Payroll' },
    { when: 14, cents: -PAY, payee: 'Invented employer', category: 'Payroll' },
    ...(row ? [row] : []), ...extraRows,
  ].filter((entry) => entry.when <= readDay);
  let cents = OPENING;
  for (const entry of journal) if (!entry.pending) cents -= entry.cents;
  w.accounts.find((account) => account.id === 'chequing-a').value = cents / 100;
  w.transactions = journal.map((entry) => H.lm({
    id: entry.id, date: date(entry.when), account: entry.account || 'chequing-a', amount: entry.cents / 100,
    payee: entry.payee, category: entry.category, notes: entry.notes, pending: entry.pending === true,
    raw: entry.recurring == null ? entry.raw : { recurring_id: Number(entry.recurring), ...entry.raw },
  }));
  configure(w);
  return { w, cents };
}

async function read(options) {
  H.resetCaptures();
  const { w, cents } = serve(options);
  const served = H.dataOf(w);
  assert.equal(served.error, null, 'the invented world reads');
  const page = await loadStackPage({ data: served.data });
  const views = page.context().recommendation.payPeriodViews;
  const first = views.find((view) => view.start === date(0));
  const second = views.find((view) => view.start === date(14));
  const cell = (view, id) => (view.bills || []).find((bill) => bill.id === id);
  const surplus = (view) => Math.round(view.stackSummary.surplus.amount * 100);
  return { served, first, second, cell, surplus, cents, packet: served.packet, views };
}


const { spawnSync } = require('node:child_process');
const path = require('node:path');
const cents = (n) => (n == null ? null : Math.round(n * 100));
const PHONE = { id: 7210601, payee: 'Invented phone co', category: 'Utilities', cents: 5800 };
const WATER = { id: 7210602, payee: 'Invented water works', category: 'Utilities', cents: 6400 };
const debit = (bill, when, extra = {}) => ({ ...bill, when, ...extra });

// What one served read publishes for the bill under test, as plain numbers: its row (status, actual, remaining), the Other
// spending of the pay period the debit posted in, both periods' Surplus and the Bills cash (live balance and the balance
// after deductions), so a mutant that changes any of them is caught by comparison with the hand journal.
async function shape(readDay, row, billId, options = {}) {
  const r = await read({ readDay, row, ...options });
  const view = (period) => period.bills.find((bill) => bill.id === billId);
  const owner = [r.first, r.second].find((period) => view(period));
  const item = view(owner);
  const other = (period) => cents((period.householdBudget.find((entry) => entry.id === 'other-spending') || {}).spent);
  return {
    period: owner.start, status: item.status, actual: cents(item.actual), remaining: cents(item.remaining),
    otherFirst: other(r.first), otherSecond: other(r.second),
    surplusFirst: cents(r.first.stackSummary.surplus.amount), surplusSecond: cents(r.second.stackSummary.surplus.amount),
    live: cents(r.second.liveCurrentBalance ?? r.first.liveCurrentBalance), afterDeductions: cents(r.second.balanceAfterDeductions),
    hand: r.cents,
  };
}
const settled = (s) => s.status === 'PAID' && s.remaining === 0;

async function shapes() {
  const linked = (bill, when) => debit(bill, when, { recurring: bill === PHONE ? PHONE_ID : WATER_ID });
  const out = {};
  // Both directions across a payday, linked: phone due Fri Oct 23 (a payday) paid the day before; water due Thu Oct 22
  // (the last day of the earlier period) paid the day after.
  out.phoneEarly13 = await shape(13, linked(PHONE, 13), 'phone');
  out.phoneEarly14 = await shape(14, linked(PHONE, 14 - 1), 'phone');
  out.phoneEarly16 = await shape(16, linked(PHONE, 13), 'phone');
  out.phoneEarly12 = await shape(13, linked(PHONE, 12), 'phone');
  out.phoneLate16 = await shape(16, linked(PHONE, 16), 'phone');
  out.waterLate14 = await shape(14, linked(WATER, 14), 'water');
  out.waterLate16 = await shape(16, linked(WATER, 14), 'water');
  out.waterLate15 = await shape(15, linked(WATER, 15), 'water');
  out.waterEarly11 = await shape(13, linked(WATER, 11), 'water');
  // Controls that must not move: the same debit on its due day (the incumbent same-day matcher), settled either way.
  out.phoneOnTime = await shape(14, linked(PHONE, 14), 'phone');
  out.waterOnTime = await shape(14, linked(WATER, 13), 'water');
  // Fail closed: each of these debits is the same posted amount a day before the due date, and none of them may settle it.
  out.unlinked = await shape(13, debit(PHONE, 13), 'phone');
  out.wrongId = await shape(13, debit(PHONE, 13, { recurring: '9999999' }), 'phone');
  out.wrongIdWithNote = await shape(13, debit(PHONE, 13, { recurring: '9999999', notes: 'bill paid: Phone' }), 'phone',
    { rules: { phone: { lunchMoneyItemNames: ['Phone'] } } });
  out.sharedId = await shape(13, linked(PHONE, 13), 'phone', { rules: { water: { lunchMoneyRecurringIds: [PHONE_ID] } } });
  out.twoIdRule = await shape(13, linked(PHONE, 13), 'phone', { rules: { phone: { lunchMoneyRecurringIds: [PHONE_ID, '7210699'] } } });
  out.pending = await shape(13, debit(PHONE, 13, { recurring: PHONE_ID, pending: true }), 'phone');
  out.wrongAccount = await shape(13, debit(PHONE, 13, { recurring: PHONE_ID, account: 'chequing-b' }), 'phone');
  out.fourEarly = await shape(13, linked(PHONE, 10), 'phone');
  out.threeLate = await shape(17, linked(PHONE, 17), 'phone');
  out.transfer = await shape(13, debit(PHONE, 13, { recurring: PHONE_ID, raw: { kind: 'transfer' } }), 'phone');
  out.cardPayment = await shape(13, debit(PHONE, 13, { recurring: PHONE_ID, raw: { kind: 'card-payment' } }), 'phone');
  out.aboveRange = await shape(13, debit(PHONE, 13, { recurring: PHONE_ID, cents: 11600 }), 'phone');
  out.twoLinkedDebits = await shape(15, linked(PHONE, 13), 'phone', { extraRows: [{ ...linked(PHONE, 15), id: 7210691 }] });
  // Precedence: the due-day linked debit is the incumbent's; a linked lookalike a day earlier never settles beside it.
  out.dueDayBeatsLookalike = await shape(14, linked(PHONE, 14), 'phone', { extraRows: [{ ...linked(PHONE, 13), id: 7210692 }] });
  // The existing exact-note proof is unchanged.
  out.exactNote = await shape(13, debit(PHONE, 13, { notes: 'bill paid: Phone' }), 'phone',
    { rules: { phone: { lunchMoneyItemNames: ['Phone'] } } });
  return out;
}

function expectSettled(s, label, hand) {
  assert.ok(settled(s), label + ': the occurrence reads paid with nothing left due: ' + JSON.stringify(s));
  assert.equal(s.actual, hand.actual, label + ': it takes the posted amount');
  assert.equal(s.live, s.hand, label + ': the Bills cash is the hand journal balance');
  for (const [key, value] of Object.entries(hand.expect || {})) assert.equal(s[key], value, label + ': ' + key);
}
function expectUnsettled(s, label, other) {
  assert.ok(!settled(s), label + ': the occurrence stays unpaid: ' + JSON.stringify(s));
  assert.equal(s.live, s.hand, label + ': the Bills cash is the hand journal balance');
  assert.equal(s.otherFirst, other, label + ': the debit stays household spending');
}

function prove(s) {
  const phone = { actual: 5800 };
  // phone read on Oct 22 (day 13), paid that day, due Oct 23: both periods' Surplus are the hand figures, no Other spending.
  expectSettled(s.phoneEarly13, 'phone paid the day before its payday-due date', { ...phone, expect: { surplusFirst: SURPLUS.first, surplusSecond: SURPLUS.second, otherFirst: 0 } });
  expectSettled(s.phoneEarly14, 'the same phone read on the payday', { ...phone, expect: { surplusSecond: SURPLUS.second, afterDeductions: SURPLUS.second, otherFirst: null } });
  expectSettled(s.phoneEarly16, 'the same phone read two days later', { ...phone, expect: { surplusSecond: SURPLUS.second } });
  expectSettled(s.phoneEarly12, 'phone paid two days early', { ...phone, expect: { surplusFirst: SURPLUS.first, surplusSecond: SURPLUS.second, otherFirst: 0 } });
  expectSettled(s.phoneLate16, 'phone paid two days late', { ...phone, expect: { surplusSecond: SURPLUS.second } });
  const water = { actual: 6400 };
  expectSettled(s.waterLate14, 'water paid the day after its payday-edge due date', { ...water, expect: { surplusSecond: SURPLUS.second, otherSecond: 0 } });
  expectSettled(s.waterLate16, 'the same water read two days later', { ...water, expect: { surplusSecond: SURPLUS.second, otherSecond: 0 } });
  expectSettled(s.waterLate15, 'water paid two days late', { ...water, expect: { surplusSecond: SURPLUS.second, otherSecond: 0 } });
  expectSettled(s.waterEarly11, 'water paid two days early', { ...water, expect: { surplusFirst: SURPLUS.first, otherFirst: 0 } });
  // Both directions equal the on-time control, field for field except the dated cash, which the hand journal pins.
  for (const [late, ontime, label] of [['waterLate14', 'waterOnTime', 'water'], ['phoneEarly14', 'phoneOnTime', 'phone']]) {
    assert.equal(s[late].surplusSecond, s[ontime].surplusSecond, label + ': Surplus equals the on-time control');
    assert.equal(s[late].afterDeductions, s[ontime].afterDeductions, label + ': Balance After Deductions equals the on-time control');
    assert.equal(s[late].otherSecond, s[ontime].otherSecond, label + ': Other spending equals the on-time control');
  }
  expectSettled(s.phoneOnTime, 'phone on its due day', phone);
  expectSettled(s.waterOnTime, 'water on its due day', water);
  // The unlinked and unproven debits keep today's behaviour: spent in Other, the occurrence still due (a hand 58 / 64).
  expectUnsettled(s.unlinked, 'an unlinked debit', 5800);
  assert.equal(s.unlinked.surplusFirst, SURPLUS.first - 5800, 'an unlinked debit is charged in its own period');
  for (const [key, label] of [['wrongId', 'a different native ID'], ['wrongIdWithNote', 'a different native ID beside an exact paid note'],
    ['twoIdRule', 'a rule naming two recurring IDs'], ['wrongAccount', 'the wrong account'],
    ['transfer', 'a transfer'], ['cardPayment', 'a card payment']]) expectUnsettled(s[key], label, 5800);
  // A shared ID is an ambiguous link the incumbent holds To confirm (unchanged); an above-range debit is spent in full.
  expectUnsettled(s.sharedId, 'an ID shared by two rules', 0);
  expectUnsettled(s.aboveRange, 'an above-range amount', 11600);
  expectUnsettled(s.fourEarly, 'four days early', 5800);
  expectUnsettled(s.threeLate, 'three days late', null);
  assert.equal(s.threeLate.otherSecond, 0, 'three days late: the debit is the period it posted in, as before');
  assert.ok(!settled(s.pending), 'a pending debit settles nothing');
  assert.ok(!settled(s.twoLinkedDebits), 'two linked debits for one occurrence settle neither');
  // One incumbent same-day payment; the lookalike a day earlier is still household spending.
  expectSettled(s.dueDayBeatsLookalike, 'the due-day linked debit', { actual: 5800 });
  assert.equal(s.dueDayBeatsLookalike.otherFirst, 5800, 'the lookalike stays household spending');
  expectSettled(s.exactNote, 'the existing exact paid note', { actual: 5800, expect: { surplusFirst: SURPLUS.first } });
}

const FILE = path.resolve(__dirname, '..', '..', 'scripts', 'provider-observe.js');
function mutantRun(edits) {
  const code = `
    const Module = require('node:module'), fs = require('node:fs');
    const target = ${JSON.stringify(FILE)}, edits = ${JSON.stringify(edits)};
    const original = Module._extensions['.js'], read = fs.readFileSync;
    const mutate = text => edits.reduce((acc, [from, to]) => { const next = acc.replace(from, () => to); if (next === acc) throw new Error('mutant did not apply'); return next; }, text);
    fs.readFileSync = function (file, ...rest) { const out = read.call(this, file, ...rest); return file === target && typeof out === 'string' ? mutate(out) : out; };
    Module._extensions['.js'] = function (m, file) {
      if (file === target) { return m._compile(mutate(read.call(fs, file, 'utf8')), file); }
      return original(m, file);
    };
    require(${JSON.stringify(__filename)}).shapes().then(v => process.stdout.write(JSON.stringify(v)));`;
  const res = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', cwd: path.resolve(__dirname, '..', '..'), maxBuffer: 1 << 26 });
  return res.status === 0 ? JSON.parse(res.stdout) : 'CRASH: ' + res.stderr.split('\n').find((line) => /Error/.test(line));
}

async function proveLinkedBillOffDueAcrossPayday() {
  const s = await shapes();
  prove(s);
  const baseline = JSON.stringify(s);
  const mutants = {
    // Equivalent mutant, documented: the ID-equality and ownership clauses of the direct link are also refused downstream (a row whose own
    // recurring link names another item never settles an occurrence), so removing both together changes no served outcome here. They are
    // kept as the first, local refusal. The same holds for the two remaining equivalents below: a shared ID is refused where the rule set
    // stamps each rule's recurring claims (ruleMatchesTransactionIdentity), and a pending debit never enters postedIdCount (the posted-ID
    // census built before this function runs), so removing my local ownership or posted clause alone changes no served outcome. The
    // several-ID, fall-through and window gates each change an outcome and are caught.
    'a rule naming several IDs still links': [[ 'recurringIds.length === 1 && linkedId', 'linkedId' ]],
    'a different native ID falls through to the note proof': [[ '(tx.recurringId && !directLink)', 'false' ]],
    'the off-due window is four days': [[ 'const OFF_DUE_BILL_DAYS = 2;', 'const OFF_DUE_BILL_DAYS = 4;' ]],
  };
  for (const [name, edits] of Object.entries(mutants)) {
    const ran = mutantRun(edits);
    assert.ok(typeof ran === 'object', 'MUTANT ' + name + ' ran: ' + String(ran).slice(0, 200));
    assert.ok(JSON.stringify(ran) !== baseline, 'MUTANT ' + name + ' is caught');
  }
}

module.exports = { read, serve, shapes, proveLinkedBillOffDueAcrossPayday, date, SURPLUS, PHONE_ID, WATER_ID, OPENING, PAY, RENT };
if (require.main === module) proveLinkedBillOffDueAcrossPayday().then(() => console.log('PASS linked bill off due across payday'), (e) => { console.error(e); process.exit(1); });
