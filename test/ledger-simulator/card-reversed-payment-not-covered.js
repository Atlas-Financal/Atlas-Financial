'use strict';

// #2489 (Dot's FINISH, #2307 7659536164; plan 7659426480). A card payment the ledger later reverses must not read as paid on the Credit line.
// Before this change the observer dropped the reversed debit's proof (Bills read "still due"), but Credit fell back to the gross posted
// paying-side cash for that card and read the minimum covered, calculated, "paid in full" — two surfaces, two verdicts for one occurrence.
//
// The repair carries one scoped, identity-free status: the observer lists the card row and the original statement occurrence whose proof the
// existing qualified reversal predicate withdrew (packet.reversedPayments: id, scheduledDate, reversedOn — no debit or reversal identity, no
// amount, no text). Bills keeps its planned and due row and its own verdict, and flags that occurrence; Credit then shows no paid check and no
// minimum-paid figure for it, in the current and the upcoming period, never the gross fallback. UNKNOWN, not zero: the figure is withdrawn, it
// is not claimed unpaid. Nothing is netted, no payment is guessed to be the reversed one, and the sufficient-survivor case stays unresolved.
//
// Invented data only (test/fixtures/card-coverage-aggregate-world, the real observer, the live plan and the served page). Hand arithmetic: the
// confirmed statement minimum is 25. Current shape: pay period 2026-12-04..12-17, as of 12-10, due 12-12 (the issuer date; scheduled 12-11).
// Upcoming shape: as of 2026-10-03, due 10-26 in the next pay period.
const { withSimulatorCardEvidence } = require('../lib/invented-card-evidence');
const assert = require('node:assert/strict');
const Live = require('../../scripts/live-plan');
const { loadStackPage } = require('../lib/budget-page-harness');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const identity = { rules: [], billPaymentPayees: [] };
const identityModule = require.resolve('../../docs/connectivity/transaction-identity.json');
const worldModule = require.resolve('../fixtures/card-coverage-aggregate-world');
const backfillModule = require.resolve('../fixtures/card-backfill-data');
function loadWorld() {
  const modules = [identityModule, backfillModule, worldModule];
  const prior = modules.map(id => require.cache[id]);
  require.cache[identityModule] = { id: identityModule, loaded: true, exports: identity };
  try { return require(worldModule).world; }
  finally { modules.forEach((id, i) => { if (prior[i]) require.cache[id] = prior[i]; else delete require.cache[id]; }); }
}
const minimum = 25;
const CURRENT = { asOf: '2026-12-10', day: 11, firstDue: '2026-09-11', scheduled: '2026-12-11', due: '2026-12-12', minimumDate: '2026-11-20', anchor: '2026-08-14',
  pay: '2026-12-08', later: '2026-12-09', earlierPay: '2026-11-12', closeDay: 23, close: '2026-11-23' };
const UPCOMING = { asOf: '2026-10-03', day: 25, firstDue: '2026-09-25', scheduled: '2026-10-25', due: '2026-10-26', minimumDate: '2026-09-25', anchor: null,
  pay: '2026-10-03', later: '2026-10-03', earlierPay: '2026-09-28', closeDay: 1, close: '2026-10-01' };
const SHAPES = { current: CURRENT, upcoming: UPCOMING };

const pay = (amount, date, note = 'card payment: Travel Visa') => [
  ['bills', amount, date, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes: note }],
  ['card', -amount, date, 'credit', { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }]];
const reversal = (amount, date, account = 'card') => [account, amount, date, 'purchase',
  { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' }];
const bankCredit = (amount, date) => ['bills', -amount, date, 'cash',
  { payee: 'AB123 PAYMENT REVERSED', original_name: 'AB123 PAYMENT REVERSED', category_name: 'Transfer' }];
const statementNote = close => '\nminimum: TD Travel Visa, ' + close + ' statement';

async function read(shape, rows, { twoCards = false, statement = true, editEvidence = null, payDownOnly = null } = {}) {
  const world = loadWorld();
  const x = world(rows, { asOf: shape.asOf, minimumDate: shape.minimumDate, identity, twoCards, edit(example) {
    const row = example.data.plan.obligations[0];
    delete row.date; delete row.lastDue; row.frequency = shape.weekly ? 'weekly' : 'monthly'; row.day = shape.day; row.firstDue = shape.firstDue;
    if (statement) row.statementOccurrences = [{ scheduledDate: shape.scheduled, dueDate: shape.due, minimum, currency: 'cad', confidence: 'confirmed', dateConfidence: 'confirmed' }];
    if (shape.anchor) example.data.plan.income[0].anchor = shape.anchor;
    if (payDownOnly) example.data.plan.cardPurchaseCoverage.payDownOnly = payDownOnly;
    example.data.debts[0].statementCloseDay = shape.closeDay;
    for (const account of example.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  } });
  const { data } = Live.fromObservation(x);
  if (editEvidence) editEvidence(data.plan.cardMinimumCategoryEvidence);
  // Dec 18 card evidence ruling. Supply known zeroes for absent roster cards.
  withSimulatorCardEvidence(data, require('../../public/forecast'));
  const page = await loadStackPage({ data });
  assert.equal(page.status(), 'rendered');
  const views = page.context().recommendation.payPeriodViews;
  const rowsOf = v => (v.bills || []).filter(b => b.id === 'travel');
  const view = views.find(v => rowsOf(v).some(b => b.date === shape.due));
  return { views, view, row: view && rowsOf(view).find(b => b.date === shape.due), evidence: data.plan.cardMinimumCategoryEvidence };
}
const creditLine = v => v.stackSummary.credit.lines.find(l => l.id === 'travelvisa');
const deductions = v => ({ creditDeduction: creditLine(v).deduction.amount, surplusCredit: v.stackSummary.surplus.terms.credit,
  billsCardMinimum: v.stackSummary.bills.cardMinimums.find(c => c.debtId === 'travelvisa').amount, billsOther: v.stackSummary.bills.other,
  assignedBills: v.predictedEndingBalanceTerms.assignedBills, surplus: v.stackSummary.surplus.amount });
const coverage = r => { const l = creditLine(r.view); return [l.minimumCovered.value, l.minimumCovered.trust, l.minimumPaid.amount, l.minimumPaid.trust]; };
const WITHDRAWN = [ 'unknown', 'unavailable', null, 'unavailable' ];

// Both periods read the same way: Bills keeps its still-due verdict, Credit shows no paid claim and no proved-unpaid claim.
// surplusCredit, which the one card's own line holds too, is worked out by hand for each case (HAND, below); every other figure equals the reading with the same card rows and no payment.
function assertWithdrawn(label, r, base, sameCardRows, surplusCredit, surplus = deductions(sameCardRows.view).surplus) {
  assert.deepEqual(coverage(r), WITHDRAWN, label + ': Credit shows no paid check and no minimum-paid figure (unknown, not covered, not zero)');
  assert.notEqual(creditLine(r.view).minimumCovered.value, false, label + ': and does not claim the minimum proved unpaid');
  assert.ok(creditLine(r.view).minimumCovered.reasons.length > 0 || creditLine(r.view).minimumPaid.reasons.length > 0, label + ': with a stated reason');
  assert.equal(r.row.status, 'still due', label + ': Bills keeps its still-due verdict');
  assert.equal(r.row.householdPaymentStatus ?? null, null, label + ': no household payment status');
  assert.equal(r.row.paymentReversed, true, label + ': Bills marks only this occurrence');
  assert.equal(r.row.date, base.row.date, label + ': the planned and due row is unmoved');
  assert.equal(r.row.planned ?? r.row.amount, base.row.planned ?? base.row.amount, label + ': and its planned amount');
  assert.deepEqual(deductions(r.view), { ...deductions(sameCardRows.view), creditDeduction: surplusCredit, surplusCredit, surplus }, label + ': the Credit term of Surplus and the card line that holds it, as worked out by hand; the Bills figures equal the reading with the same card rows and no payment');
}

// The Credit term of Surplus, by hand. Money that left Bills counts once (Amendment 3.11) until the bank's own credit is seen, and the
// minimum of 25 is still owed. No bank credit is seen in (1), (2) and (3).
//   Current: the cash left in this period. (1) 25 gone + 25 owed = 50. (2) The 10 is gone; the 15 stands inside the 25 this occurrence takes:
//   10 + 25 = 35. (3) 10 and 15 gone + 25 owed = 50.
//   Upcoming: the cash left on 10-03, in the period before the one shown, so that period's own minimum is all it takes. (1) and (3) nothing
//   stands: 25. (2) The 15 stands. It was sent after the statement closed (10-01) and before the due date (10-26), so it counts toward this
//   minimum (one hold per card, amendment 3.8, and a minimum met is not held again): 25 - 15 = 10, and Surplus 850 - 10 = 840.
const HAND = { current: { one: 50, two: 35, three: 50 }, upcoming: { one: 25, two: 10, three: 25 } };

async function proveReversedPaymentNotCovered() {
  for (const [name, S] of Object.entries(SHAPES)) {
    const label = s => name + ' / ' + s;
    const none = await read(S, []);
    const one = await read(S, pay(minimum, S.pay));
    assert.equal(none.view.role, name === 'current' ? 'active' : 'future', name + ': the occurrence sits in the ' + name + ' period');
    assert.equal(none.evidence?.reversedPayments, undefined, label('no payment') + ': no reversal list on the packet (shape unchanged)');
    assert.equal(creditLine(none.view).minimumCovered.value === true, false, label('no payment') + ': not covered');
    assert.equal(none.row.status, 'still due');
    assert.equal(none.row.paymentReversed, undefined, label('no payment') + ': no reversal flag');
    assert.deepEqual(coverage(one).slice(0, 3), [true, 'calculated', minimum], label('one payment') + ': covered, minimum paid in full (unchanged)');
    assert.equal(one.row.householdPaymentStatus, 'paid', label('one payment') + ': Bills paid');
    assert.equal(one.row.paymentReversed, undefined, label('one payment') + ': not flagged');

    // (1) The only payment, reversed afterwards: the old gross-cash fallback read covered / calculated / paid in full here.
    // The reversal row is a card-side movement of its own (a posted card charge): the deduction baseline keeps that row and has no payment.
    const rowsOnly = await read(S, [reversal(minimum, S.later)]);
    const only = await read(S, pay(minimum, S.pay).concat([reversal(minimum, S.later)]));
    assert.deepEqual(only.evidence.reversedPayments.map(p => Object.keys(p).sort().join()), ['id,reversedOn,scheduledDate'], label('(1)') + ': one dated status, no payment identity, no amount, no text');
    assert.equal(only.evidence.reversedPayments[0].scheduledDate, S.scheduled, label('(1)') + ': for the exact original statement occurrence');
    assertWithdrawn(label('(1) only payment reversed'), only, none, rowsOnly, HAND[name].one);
    // Bills shows the bank's credit: the 25 is back, and only the 25 owed is left.
    const given = await read(S, pay(minimum, S.pay).concat([reversal(minimum, S.later), bankCredit(minimum, S.later)]));
    assert.equal(deductions(given.view).surplusCredit, 25, label('(1) and the bank credit') + ': the Credit term is the minimum alone');

    // (2) Two statement-noted part payments that together cover the minimum. The one reversal takes away the paid verdict of the whole minimum:
    // the 10 must be paid again, the 15 stands.
    const parts = pay(10, S.pay, 'card payment: Travel Visa' + statementNote(S.close)).concat(pay(15, S.pay, 'card payment: Travel Visa' + statementNote(S.close)));
    const splitPaid = await read(S, parts);
    assert.equal(creditLine(splitPaid.view).minimumCovered.value, true, label('two parts') + ': paid and covered before any reversal (control)');
    const splitReversed = await read(S, parts.concat([reversal(10, S.later)]));
    assertWithdrawn(label('(2) two parts, one reversal'), splitReversed, none, rowsOnly, HAND[name].two, name === 'upcoming' ? 840 : undefined);
    if (name === 'upcoming') {
      // The other half: the period in which the 10 and the 15 were sent takes the whole 25, because both left Bills and no bank credit is seen.
      // By hand, over both periods: 25 + 10 = 35 = the 25 that left Bills and the 10 that must be paid again.
      const sending = r => r.views.find(v => v.role === 'active').stackSummary.surplus.amount;
      assert.equal(sending(none) - sending(splitReversed), 10 + 15, label('(2) two parts, one reversal') + ': the period that sent them takes the whole 25');
    }
    // (3) Both withdrawn.
    const bothReversed = await read(S, parts.concat([reversal(10, S.later), reversal(15, S.later)]));
    assertWithdrawn(label('(3) both reversed'), bothReversed, none, rowsOnly, HAND[name].three);

    // Controls that must not change: a reversal dated BEFORE the payment, a pending reversal, a non-payment return, another card's reversal.
    const before = await read(S, pay(minimum, S.pay).concat([reversal(minimum, S.earlierPay)]));
    assert.deepEqual(coverage(before), coverage(one), label('reversal dated before the payment') + ': cannot cancel it, reads as the paid reading');
    assert.equal(before.row.paymentReversed, undefined);
    const pendingRev = await read(S, pay(minimum, S.pay).concat([[reversal(minimum, S.later)[0], minimum, S.later, 'purchase', { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer', is_pending: true }]]));
    assert.deepEqual(coverage(pendingRev), coverage(one), label('pending reversal') + ': not posted, changes nothing');
    const refund = await read(S, pay(minimum, S.pay).concat([['card', -12, S.later, 'refund']]));
    assert.deepEqual(coverage(refund), coverage(one), label('ordinary purchase refund') + ': not a payment reversal, changes nothing');
    assert.equal(refund.row.paymentReversed, undefined);
    // (4) Deadline straddle: an equal payment in the PREVIOUS statement cycle plus one in this cycle, and ONE reversal that could cancel either.
    // The previous-cycle payment is not this occurrence's proof; the reversal withdraws this cycle's proof; the minimum is never read paid.
    const straddle = await read(S, pay(minimum, S.earlierPay).concat(pay(minimum, S.pay), [reversal(minimum, S.later)]));
    assert.notEqual(creditLine(straddle.view).minimumCovered.value, true, label('(4) straddle') + ': never read covered');
    assert.equal(straddle.row.householdPaymentStatus ?? null, null, label('(4) straddle') + ': Bills never reads it paid');
    assert.equal(creditLine(straddle.view).minimumPaid.amount === minimum, false, label('(4) straddle') + ': no minimum-paid figure from the gross fallback');
    // Stale / malformed / ambiguous statuses withdraw nothing: they are ignored, so a paid occurrence stays exactly as the paid reading.
    const bad = [['duplicate entries', e => { e.reversedPayments = [e.reversedPayments[0], e.reversedPayments[0]]; }],
      ['not a calendar date', e => { e.reversedPayments[0].reversedOn = '2026-13-45'; }],
      ['dated after the packet', e => { e.reversedPayments[0].reversedOn = '2999-01-01'; }],
      ['an unknown card row', e => { e.reversedPayments[0].id = 'no-such-row'; }],
      ['an occurrence the row does not have', e => { e.reversedPayments[0].scheduledDate = '2026-01-01'; }],
      ['not a list', e => { e.reversedPayments = { id: 'travel' }; }]];
    for (const [what, edit] of bad) {
      const injected = await read(S, pay(minimum, S.pay).concat([reversal(minimum, S.later)]), { editEvidence: e => { edit(e); } });
      assert.equal(injected.row.paymentReversed, undefined, label('a status with ' + what) + ': ignored, no flag');
    }
    if (name === 'current') {
      const heldOne = await read(S, pay(minimum, S.pay).concat([['card', 12, S.pay, 'purchase']]), { payDownOnly: ['travelvisa'] });
      const heldRev = await read(S, pay(minimum, S.pay).concat([reversal(minimum, S.later), ['card', 12, S.pay, 'purchase']]), { payDownOnly: ['travelvisa'] });
      assert.deepEqual(coverage(heldRev), WITHDRAWN, label('a held card with its payment reversed') + ': unknown, never the gross fallback');
      assert.equal(heldRev.row.paymentReversed, true);
      assert.equal(heldOne.row.paymentReversed, undefined, label('control') + ': the held card without a reversal is not flagged');
    }
    // Independent proof wins: a withdrawn status injected beside a payment that independently covers the whole minimum cannot reopen
    // the gross fallback or hide the paid read; a PARTIAL payment beside a withdrawn status stays unknown.
    const withStatus = e => { e.reversedPayments = [{ id: 'travel', scheduledDate: S.scheduled, reversedOn: S.later }]; };
    const full = await read(S, pay(minimum, S.pay), { editEvidence: withStatus });
    assert.deepEqual(coverage(full), coverage(one), label('independent full proof') + ': still covered, the status cannot hide it');
    assert.equal(full.row.householdPaymentStatus, 'paid');
    const partialPaid = await read(S, pay(10, S.pay), { editEvidence: withStatus });
    assert.deepEqual(coverage(partialPaid), WITHDRAWN, label('a partial record') + ': beside a withdrawn status stays unknown, never reopens the gross fallback');
    const other = await read(S, pay(minimum, S.pay).concat([reversal(minimum, S.later, 'card2')]), { twoCards: true });
    assert.deepEqual(coverage(other), coverage(one), label('another card\'s reversal') + ': the second-card control stays covered');
    assert.equal(other.row.paymentReversed, undefined);
  }
  // Two occurrences of one card in one served period. A single monthly row yields one occurrence per period, so the combined-verdict rule is
  // pinned at the function that owns it (earlyMinimumPayments), with rows shaped exactly as Bills publishes them: one affected occurrence and one
  // independently covered occurrence make ONLY the card's combined verdict unknown; two clean rows keep the existing skip; an affected row that
  // independent proof already paid in full is not withdrawn; another card in the same call is untouched.
  const Cards = require('../../public/forecast-card-period');
  const rowOf = (debtId, extra) => ({ part: 'cardMinimum', debtId, row: { occurrenceKey: debtId + '@x', cashPaid: 25, cashSentDates: ['2026-09-01'], householdPaymentStatus: 'paid', ...extra } });
  const combined = (rows, minimums) => { Cards.rememberMinimumBillRows(minimums, rows); return Cards.earlyMinimumPayments(minimums, '2026-10-01', () => ({ end: '2026-09-30' }), () => new Set()); };
  const two = [{ debtId: 'travelvisa', amount: 25 }];
  const affected = combined([rowOf('travelvisa', { paymentReversed: true, householdPaymentStatus: undefined, cashPaid: undefined }), rowOf('travelvisa', {})], two);
  assert.deepEqual(affected.get('travelvisa'), { amount: null, trust: 'unavailable', reasons: ['card-payment-reversed'], reversed: true },
    'one affected and one independently covered occurrence: the combined verdict is unknown, not zero, not the covered one');
  assert.equal(combined([rowOf('travelvisa', {}), rowOf('travelvisa', {})], [{ debtId: 'travelvisa', amount: 25 }]).size, 0, 'two clean occurrences keep the existing skip (no hold, no spread)');
  assert.equal(combined([rowOf('travelvisa', { paymentReversed: true })], [{ debtId: 'travelvisa', amount: 25 }]).get('travelvisa')?.reversed, undefined,
    'an affected row independent proof already paid in full is not withdrawn');
  const withOther = combined([rowOf('travelvisa', { paymentReversed: true, householdPaymentStatus: undefined }), rowOf('mbna', {})], [{ debtId: 'travelvisa', amount: 25 }, { debtId: 'mbna', amount: 25 }]);
  assert.equal(withOther.get('travelvisa').reversed, true);
  assert.equal(withOther.get('mbna').trust, 'calculated', 'the second card keeps its own covered reading');
  // Mutants: the same served shapes against the runtime with one line changed each; every one must change a served figure.
  const baseline = JSON.stringify(await shapes());
  const mutants = {
    'the Bills flag is dropped': ['public/forecast-bills.js', "...(paymentReversed ? { paymentReversed: true } : {}),", ''],
    'Credit does not read the withdrawn status': ['public/forecast-card-period.js', "occurrencePaid?.reversed === true ? { amount: null, trust: 'unavailable', reasons: occurrencePaid.reasons.slice() }\n        : upcomingProof", 'upcomingProof'],
    'the observer does not record the status': ["scripts/card-minimum-category.js", "reversals.push(status);", "void status;"],
    'the card is not made unknown': ['public/forecast-card-period.js', "result.set(String(debtId), { amount: null, trust: 'unavailable', reasons: ['card-payment-reversed'], reversed: true });", 'void 0;'],
  };
  for (const [name, [file, from, to]] of Object.entries(mutants)) {
    const ran = mutantRun(file, from, to);
    assert.equal(typeof ran, 'object', 'MUTANT ' + name + ' ran: ' + ran);
    assert.notEqual(JSON.stringify(ran), baseline, 'MUTANT ' + name + ' is caught');
  }
  console.log('PASS card reversed payment not covered: current and upcoming grid');
}

// What the served page shows for the only-payment-reversed case in each period (the mutants must move it).
async function shapes() {
  const out = {};
  for (const [name, S] of Object.entries(SHAPES)) {
    const r = await read(S, pay(minimum, S.pay).concat([reversal(minimum, S.later)]));
    out[name] = [coverage(r), r.row.paymentReversed ?? null];
  }
  // A card held To confirm (a pay-down-only card with one unexpected row) has its own current-period path: the withdrawn status must hold there too.
  const held = await read(CURRENT, pay(minimum, CURRENT.pay).concat([reversal(minimum, CURRENT.later), ['card', 12, CURRENT.pay, 'purchase']]), { payDownOnly: ['travelvisa'] });
  out.held = [coverage(held), held.row.paymentReversed ?? null];
  return out;
}
function mutantRun(file, from, to) {
  const target = path.resolve(__dirname, '..', '..', file);
  const code = `
    const Module = require('node:module'), fs = require('node:fs');
    const target = ${JSON.stringify(target)}, from = ${JSON.stringify(from)}, to = ${JSON.stringify(to)};
    const original = Module._extensions['.js'], read = fs.readFileSync;
    const mutate = text => { const next = text.replace(from, () => to); if (next === text) throw new Error('mutant did not apply'); return next; };
    fs.readFileSync = function (file, ...rest) { const out = read.call(this, file, ...rest); return file === target && typeof out === 'string' ? mutate(out) : out; };
    Module._extensions['.js'] = function (m, file) {
      if (file === target) { return m._compile(mutate(read.call(fs, file, 'utf8')), file); }
      return original(m, file);
    };
    require(${JSON.stringify(__filename)}).shapes().then(v => process.stdout.write(JSON.stringify(v)));`;
  const res = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', cwd: path.resolve(__dirname, '..', '..') });
  return res.status === 0 ? JSON.parse(res.stdout) : 'CRASH: ' + res.stderr.split('\n').find(line => /Error/.test(line));
}
module.exports = { proveReversedPaymentNotCovered, shapes };
if (require.main === module) proveReversedPaymentNotCovered().then(() => {}, e => { console.error(e); process.exit(1); });
