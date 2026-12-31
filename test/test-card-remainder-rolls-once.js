'use strict';
/* An unpaid card remainder rolls over to the next pay period, once (Dale, lead 13 item B; LEAD 14 #1620 7182740397 part
 * 3, mechanics 7194071146). The card ledger is the one authority: when the current pay period opens, a minimum of the
 * period just closed that its own payments met only in part (a known remainder) becomes one carried line in the current
 * period, "carried from" its original date, paid first by this period's payments. The walk and the Bills rows read
 * that same line.
 *   1. Partly paid (20 of 25): 5.00 is carried; the Bills row says "carried from", 5.00 still due, estimated; the cash
 *      walk deducts it once.
 *   2. Paid this period: like any card minimum, the row keeps the 5.00 planned and shows what was paid as actual (a
 *      5.00 payment marks it paid, a 2.00 payment leaves 3.00), so paying it never puts the cash back into the period's
 *      bill load, Balance After Deductions or the next opening (T3 review of record on #1663, finding 1). Either way
 *      cash counts the carry once.
 *   3. Paid in full: nothing rolls. Not paid at all: the whole confirmed statement minimum carries (#2440: a quiet payday
 *      does not forgive a confirmed minimum; TL ruling Dec 19, 12:45 PT).
 *   4. Once: two pay periods later the unpaid remainder is still ONE line, carried from its original date into the
 *      current period (#2440), never one per period and never grown.
 *   5. No carry onto a recorded statement this period (it already includes the past-due amount).
 *   6. Mutants: the carry removed; the carry ignoring this period's payments (a double count); and one per repair.
 *  10. Only a shortfall against a statement minimum rolls (Dale, #821 7551918654; #2379); a shortfall against a planned or
 *      estimated amount, or a confirmed recurring payment row, carries nothing.
 *   7. The Stack bills split counts the carry as its card's minimum, so Credit nets it once (finding 2).
 *   8. An unrelated unknown-amount bill does not drop the carry from the debt or cash walk (finding 3).
 *   9. Only a payment the household noted to the card ("card payment: <card>", not "(by amount)") makes or pays down
 *      a carry (Grok Bot, rule 17): an unnamed transfer-to-card, often purchase backfill, does neither.
 * Invented world (test/fixtures/card-coverage-aggregate-world.js): pay periods 09-18..10-01, 10-02..10-15,
 * 10-16..10-29; Bills 500; one 25 card minimum due 2026-09-25. Every expectation is written by hand.
 * `node test/test-card-remainder-rolls-once.js` */
const { readForecastSource } = require('./lib/engine-source');
const { CARD_PURCHASE_MATCHING_SCRIPT, FORECAST_BILLS_SCRIPT } = require('./lib/engine-scripts');
const path = require('node:path');
const Module = require('node:module');
const F = require('../public/forecast');
const { world: plainWorld, run } = require('./fixtures/card-coverage-aggregate-world');
// Owner rule (Dale, #821 7551918654; #2379): the minimum is what the issuer's statement sets, so only a shortfall against a
// statement minimum rolls. Every carry case below therefore runs on the card's recorded statement minimum (25, due the 25th);
// the same partial payment against a planned or estimated amount is section 10, and carries nothing.
const statementMinimum = x => { x.data.plan.obligations[0].statementOccurrences = [{ scheduledDate: '2026-09-25', dueDate: '2026-09-25',
  minimum: 25, currency: 'cad', confidence: 'confirmed' }]; };
const world = (rows, opts = {}) => plainWorld(rows, { ...opts, edit: x => { statementMinimum(x); if (opts.edit) opts.edit(x); } });

let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => { checks++; if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && detail ? ' — ' + detail : ''}`); };
const J = JSON.stringify;
const cents = x => Math.round(Number(x) * 100);
// A card payment the household noted to the Travel card (Grok Bot, rule 17: "partly paid" rests on confirmed
// card-payment notes only), and the same transfer with no note: a generic "TFR-TO C/C" that names no card.
const pay = (amount, date, notes = 'card payment: Travel Visa') => [['bills', amount, date, 'cash', { notes }], ['card', -amount, date, 'credit']];
const payUnnamed = (amount, date) => [['bills', amount, date, 'cash'], ['card', -amount, date, 'credit']];
const OPTS = { asOf: '2026-10-05', minimumDate: '2026-09-25' };
const carriedLines = s => (s.coverage.minimumCoverage || []).filter(r => r.carriedFrom);
const carriedRows = s => (s.period.bills || []).filter(b => b.carriedRemainder);
// The cash walk's card-minimum outflow (the weekly allowance is solved around it, so the ending balance is not the test).
const walked = s => cents(s.advice.sim.totals.obligations);

function withEngine(engine, fn) {
  const real = { ...F };
  Object.assign(F, engine);
  try { return fn(); } finally { Object.assign(F, real); }
}

console.log('1. Partly paid (20 of 25): 5.00 rolls into the current pay period');
const partial = run(world(pay(20, '2026-09-26'), OPTS));
{
  const lines = carriedLines(partial);
  ok(lines.length === 1 && cents(lines[0].due) === 500 && cents(lines[0].covered) === 0 && lines[0].carriedFrom === '2026-09-25'
    && lines[0].carriedInto === '2026-10-02', 'the card ledger carries one 5.00 line from 2026-09-25 into the 10-02 period', J(lines));
  const original = (partial.coverage.minimumCoverage || []).filter(r => !r.carriedFrom);
  ok(original.length === 1 && cents(original[0].covered) === 2000 && original[0].status === 'partial',
    'the closed period keeps its own record (20 of 25, partial): history is unchanged', J(original));
  const rows = carriedRows(partial);
  ok(rows.length === 1 && cents(rows[0].remaining) === 500 && rows[0].status === 'still due' && /carried from 2026-09-25/.test(rows[0].label)
    && rows[0].confidence === 'estimated', 'the Bills row: "carried from 2026-09-25", 5.00 still due, estimated',
    J(rows.map(r => [r.label, r.remaining, r.status, r.confidence])));
  ok(walked(partial) === 500, 'the cash walk takes the 5.00 out once (it was dropped at payday before)', J(walked(partial)));
  const { data } = partial.observed;
  const opts = F.budgetTrajectoryInputs(data, partial.advice, { weekly: 0, weeklyOverride: 0 });
  const trajectory = F.baselineTrajectory(data.plan, data.debts, OPTS.asOf, opts);
  const [first, next] = trajectory.payPeriods;
  ok(first.stage1.obligations.amount === 5 && next.stage1.obligations.amount === 0,
    'Road Ahead counts the known carry in the first period only');
}

console.log('2. Paid this period: the carry is paid first, and cash counts it once');
{
  const cleared = run(world([...pay(20, '2026-09-26'), ...pay(5, '2026-10-03')], OPTS));
  const line = carriedLines(cleared)[0];
  const paidRow = carriedRows(cleared);
  ok(line && line.status === 'covered-by-payment' && paidRow.length === 1 && cents(paidRow[0].planned) === 500
    && cents(paidRow[0].actual) === 500 && cents(paidRow[0].remaining) === 0 && paidRow[0].status === 'PAID',
    'a 5.00 payment on 10-03 covers the carried line: the row stays, 5.00 planned, 5.00 paid, nothing left, PAID',
    J(paidRow.map(r => [r.planned, r.actual, r.remaining, r.status])));
  const part = run(world([...pay(20, '2026-09-26'), ...pay(2, '2026-10-03')], OPTS));
  const rows = carriedRows(part);
  ok(rows.length === 1 && cents(rows[0].planned) === 500 && cents(rows[0].actual) === 200 && cents(rows[0].remaining) === 300,
    'a 2.00 payment: 5.00 planned, 2.00 paid, 3.00 still due', J(rows.map(r => [r.planned, r.actual, r.remaining])));
  for (const [state, expected] of [[partial, 5], [part, 3], [cleared, 0]]) {
    const actions = state.advice.currentPeriodAction.bills.filter(row => row.id.includes('#carried@'));
    ok(actions.length === 1 && actions[0].remaining === expected,
      'current-period action publishes the carried minimum once with remaining ' + expected, J(actions));
  }
  // Paying a bill during the period never puts its cash back (ARCHITECTURE.md, Balance After Deductions): the
  // period's bill load stays the 5.00 carry, and Balance After Deductions (1,000 income − 5.00 − 150 hold = 845.00)
  // and the next period's opening are the same unpaid, part paid and paid.
  const shape = s => [cents(s.period.periodBillLoad), cents(s.period.balanceAfterDeductions),
    cents((s.advice.payPeriodViews.find(v => v.start === '2026-10-16') || {}).opening)];
  ok([partial, part, cleared].every(s => J(shape(s)) === J([500, 84500, shape(partial)[2]])),
    'paying the carry moves no cash back: bill load 5.00 and Balance After Deductions 845.00 unpaid, part paid and paid; the next opening unchanged',
    J([partial, part, cleared].map(shape)));
  // What was paid this period plus what the walk still takes out is the 5.00 carry, once: 5 + 0, 2 + 3, 0 + 5.
  ok(walked(cleared) === 0 && walked(part) === 300,
    'the walk takes out 0.00 after the 5.00 payment and 3.00 after the 2.00 one: the carry leaves cash exactly once',
    J([walked(cleared), walked(part)]));
}

console.log('3. No carry when there is no known remainder');
{
  const paid = run(world(pay(25, '2026-09-26'), OPTS));
  ok(carriedLines(paid).length === 0 && carriedRows(paid).length === 0, 'paid in full: nothing rolls');
  // RE-POINT (TL ruling 12:45 PT Dec 19, product ratified: reads low, never high; #2440 "a quiet payday does not forgive a
  // confirmed minimum"). Was: a wholly unpaid minimum carried nothing ("remainder unknown"). Hand value: the confirmed
  // statement minimum is 25.00 due 09-25 and nothing paid it, so the whole 25.00 is still owed. It carries once, from
  // 2026-09-25 into the 10-02 period, nothing covered, one Bills row with 25.00 remaining. The old "nothing rolls" would
  // have dropped a confirmed 25.00 from the walk (reads HIGH), so the product's carry is the cautious side.
  const none = run(world([], OPTS));
  const noneLines = carriedLines(none), noneRows = carriedRows(none);
  ok(noneLines.length === 1 && cents(noneLines[0].due) === 2500 && cents(noneLines[0].covered) === 0
    && noneLines[0].carriedFrom === '2026-09-25' && noneLines[0].carriedInto === '2026-10-02'
    && noneRows.length === 1 && cents(noneRows[0].remaining) === 2500,
    'not paid at all: the whole confirmed 25.00 minimum carries once, from 2026-09-25 into 10-02, 0.00 covered, 25.00 still due (#2440)',
    J([noneLines, noneRows.map(r => r.remaining)]));
}

console.log('4. Once: a carried remainder keeps its original date and appears once, in the current period only');
{
  // RE-POINT (same ruling, #2440). Was: as of 10-20 the 09-25 remainder "does not roll again" (nothing carried). Hand value:
  // 25.00 minimum, 20.00 paid 09-26, so 5.00 stays owed. Nothing paid it in 10-02..10-15 (a quiet payday does not forgive
  // it), so as of 10-20 (period 10-16..10-29) it is still 5.00, still carried from 2026-09-25, now into 10-16. It is ONE
  // line (not one per period passed) and it never grows: 5.00, not 5.00 + 5.00 and not a second 25.00.
  const later = run(world(pay(20, '2026-09-26'), { ...OPTS, asOf: '2026-10-20' }));
  const laterLines = carriedLines(later);
  ok(laterLines.length === 1 && cents(laterLines[0].due) === 500 && laterLines[0].carriedFrom === '2026-09-25'
    && laterLines[0].carriedInto === '2026-10-16',
    'as of 10-20 the unpaid 09-25 remainder is one 5.00 line, still carried from 2026-09-25, now into 10-16 (not two lines, not more than 5.00)',
    J(laterLines));
}

console.log('5. No carry onto a recorded statement this period');
{
  const statement = run(world(pay(20, '2026-09-26'), { ...OPTS, edit: x => {
    const base = x.data.plan.obligations[0];
    x.data.plan.obligations.push({ ...base, id: 'travel-oct', date: '2026-10-10',
      statementOccurrences: [{ scheduledDate: '2026-10-10', dueDate: '2026-10-10', minimum: 30, currency: 'cad', confidence: 'confirmed' }] });
  } }));
  ok(carriedLines(statement).length === 0 && carriedRows(statement).length === 0,
    'the card\'s 10-10 statement (it already includes the past-due amount) takes no carry', J(carriedLines(statement)));
}

console.log('5b. The coupled debt and cash walks (Codex on #1663)');
{
  // The same obligation also due on the as-of (biweekly from 09-25: 09-25, then 10-09): its own 25 and the 5.00 carry
  // are two occurrences, so the debt walk keys them apart and the cash walk takes out 25 + 5 = 30.00.
  const biweekly = x => { const o = x.data.plan.obligations[0]; delete o.date; o.frequency = 'biweekly'; o.anchor = '2026-09-25'; };
  const sameDay = run(world(pay(20, '2026-09-26'), { ...OPTS, asOf: '2026-10-09', edit: biweekly }));
  const fullyPaid = run(world(pay(25, '2026-09-26'), { ...OPTS, asOf: '2026-10-09', edit: biweekly }));
  // The walk's own minimums (10-09 and 10-23, 25.00 each) are the same in both worlds; the carry adds exactly 5.00.
  ok(carriedRows(sameDay).length === 1 && walked(fullyPaid) === 5000 && walked(sameDay) === 5500,
    'a minimum due the same day keeps its own 25.00 beside the 5.00 carry: 50.00 + 5.00 against 50.00 fully paid',
    J([carriedRows(sameDay).length, walked(sameDay), walked(fullyPaid)]));
  // The card is observed nearly paid off (3.00 owing): a payment cannot exceed the debt it pays, so cash takes out
  // 3.00 of the carry, the same cap every other obligation gets from the debt walk.
  const owing3 = run(world(pay(20, '2026-09-26'), { ...OPTS, edit: x => { x.payload.accounts[3].balance = 3; } }));
  ok(walked(owing3) === 300, 'with 3.00 owing on the card, cash takes out 3.00 of the carry, not 5.00', J(walked(owing3)));
  const paidOff = run(world(pay(20, '2026-09-26'), { ...OPTS, edit: x => { x.payload.accounts[3].balance = 0; } }));
  ok(walked(paidOff) === 0, 'with the card paid off, the carry takes nothing out of cash', J(walked(paidOff)));
}

console.log('5c. A pay-down-only card: a payment beyond the carry still meets the next minimum early');
// Invented pay-down-only card (one-sided Bills debits with the card's payment identity, as in
// test-card-coverage-aggregate-rule section 14): 25 due 09-25 with 10 paid 09-26 leaves a 15.00 carry; the next
// minimum, 25 due 10-25, is in the period after; 60 paid 10-03. Beyond the minimum: 60 - 15 carried - 25 met early = 20.
const payDown = (amount, date) => ['bills', amount, date, 'cash', { payee: 'MBNA M/C', category_name: 'DEBT&PAYMENTS', notes: 'card payment: MBNA' }];
const PAYDOWN = { card: 'mbna', payDownOnly: ['mbna', 'triangle'], asOf: '2026-10-05', minimumDate: '2026-09-25',
  edit: x => { const b = x.data.plan.obligations[0]; x.data.plan.obligations.push({ ...b, id: 'mbna-next', date: '2026-10-25', statementOccurrences: undefined }); } };
const beyondCents = s => (s.coverage.payDownBeyondMinimum || []).reduce((sum, r) => sum + cents(r.amount), 0);
const payDownCarry = () => run(world([payDown(10, '2026-09-26'), payDown(60, '2026-10-03')], PAYDOWN));
{
  const s = payDownCarry();
  const carried = carriedLines(s);
  ok(carried.length === 1 && cents(carried[0].due) === 1500 && cents(carried[0].covered) === 1500,
    'the 15.00 carry is paid first by the 10-03 payment', J(carried));
  ok(beyondCents(s) === 2000, '60.00 - 15.00 carried - 25.00 met early = 20.00 beyond the minimum', J(beyondCents(s)));
  const next = s.advice.payPeriodViews.find(v => v.start === '2026-10-16');
  const nextRow = next && (next.bills || []).find(b => b.id === 'mbna-next');
  ok(nextRow && cents(nextRow.remaining) === 2500, 'the next period keeps its own 25.00 (the early-met part is not counted twice)',
    J(nextRow && nextRow.remaining));
}

console.log('7. The Stack bills split: the carry is its card\'s minimum (T3 review of record on #1663, finding 2)');
{
  const row = carriedRows(partial)[0];
  const split = partial.period.stackSummary && partial.period.stackSummary.bills;
  ok(row && row.stackBillPart === 'cardMinimum' && row.stackBillDebtId === 'travelvisa'
    && J(split && split.cardMinimums) === J([{ debtId: 'travelvisa', amount: 5 }]) && split.other === 0,
    'the carried row is the Travel card\'s minimum (5.00), not "other"', J([row && row.stackBillPart, split]));
}
{
  // Amendment 3.8 (one card, one hold; replaces OD-088's spill): a 50.00 card purchase this period, synced card: target
  // max(5.00 carried minimum, 50.00) = 50.00, all of it already in the groceries hold (150). The Credit deduction is
  // max(0, 50 − 50) = 0, so the adjustment against the 5.00 minimum in the bill load is 0 − 5 = −5.00 and the purchase is
  // deducted once: 1,000 − 5.00 − 150 − (−5.00) = 850.00.
  const Live = require('../scripts/live-plan');
  const { withInventedCards } = require('./lib/invented-card-evidence');
  const x = world([...pay(20, '2026-09-26'), ['card', 50, '2026-10-03', 'purchase']], { ...OPTS, edit: w => {
    w.payload.accounts[3].last_fetch = w.asOf + 'T17:00:00Z'; w.payload.accounts[3].plaid_last_successful_update = w.asOf + 'T17:00:00Z'; } });
  const o = Live.fromObservation(x), ov = o.data.liveOverlay;
  const r = F.recommend(o.data.plan, x.asOf, { debts: withInventedCards(x.asOf, o.data.debts), currentPeriodActuals: ov.currentPeriodActuals,
    cardPeriodBalanceEvidence: ov.cardPeriodBalanceEvidence, cardLiveOverlay: { applied: true, overlays: ov.overlays } });
  const v = r.payPeriodViews.find(p => p.start === '2026-10-02');
  ok(v && cents(v.balanceAfterDeductions) === 85000 && v.predictedEndingBalanceTerms && cents(v.predictedEndingBalanceTerms.cardRepaymentAdjustment) === -500,
    '3.8: the purchase is deducted once (in the hold); the carried minimum nets against it: 850.00, adjustment −5.00',
    J(v && [v.balanceAfterDeductions, v.predictedEndingBalanceTerms && v.predictedEndingBalanceTerms.cardRepaymentAdjustment]));
}

console.log('8. An unrelated unknown amount does not drop the carry (T3 review of record on #1663, finding 3)');
// An invented monthly bill with a malformed amount (unknown) turns on the debt walk's omission trace.
const unknownGym = w => { const o = w.data.plan.obligations[0];
  w.data.plan.obligations.push({ id: 'gym', label: 'Invented gym', effect: 'payment', frequency: 'monthly', day: 10, amount: '1,900',
    confidence: 'estimated', payingAccount: o.payingAccount }); };
function absorbedWithUnknown() {
  const s = run(world(pay(20, '2026-09-26'), { ...OPTS, edit: unknownGym }));
  return F.projectDebts(s.observed.data.plan, s.observed.data.debts, OPTS.asOf, { currentPeriodActuals: s.packet }).obligationAbsorbed || {};
}
{
  const absorbed = absorbedWithUnknown();
  ok(absorbed['2026-10-05:travel#carried@2026-09-25'] === 5, 'the debt walk still pays the 5.00 carry down on the card', J(absorbed));
  const s = run(world(pay(20, '2026-09-26'), { ...OPTS, edit: unknownGym }));
  const ev = (s.advice.sim.events || []).filter(e => e.carriedRemainder).map(e => [e.date, cents(-e.amount)]);
  ok(J(ev) === J([['2026-10-05', 500]]), 'the cash walk still takes the 5.00 carry out on the as-of', J(ev));
}

console.log('9. Only a payment noted to the card makes or pays a carry (Grok Bot, rule 17, #1620 7201859819)');
{
  // The 09-25 minimum met 20.00 by a transfer that names no card (often purchase backfill): its 5.00 remainder is not
  // known to be a partly paid minimum, so nothing rolls (as on main).
  const unnamed = run(world(payUnnamed(20, '2026-09-26'), OPTS));
  ok(carriedLines(unnamed).length === 0 && carriedRows(unnamed).length === 0 && walked(unnamed) === 0,
    'an unnamed 20.00 transfer-to-card makes no carry', J(carriedLines(unnamed)));
  // A note that named the card only by amount is not a confirmed card-payment note.
  const byAmount = run(world(pay(20, '2026-09-26', 'card payment: Travel Visa (by amount)'), OPTS));
  ok(carriedLines(byAmount).length === 0, 'a "(by amount)" note makes no carry', J(carriedLines(byAmount)));
  // One noted and one unnamed payment together: the remainder rests partly on the unnamed one, so nothing rolls.
  const mixed = run(world([...pay(10, '2026-09-26'), ...payUnnamed(10, '2026-09-27')], OPTS));
  ok(carriedLines(mixed).length === 0, 'a remainder that rests partly on an unnamed transfer makes no carry', J(carriedLines(mixed)));
  // A noted carry is not paid down by an unnamed 2.00 transfer this period: the line still owes 5.00.
  const shrink = run(world([...pay(20, '2026-09-26'), ...payUnnamed(2, '2026-10-03')], OPTS));
  const line = carriedLines(shrink)[0], row = carriedRows(shrink)[0];
  ok(line && cents(line.covered) === 0 && row && cents(row.remaining) === 500 && walked(shrink) === 500,
    'an unnamed 2.00 transfer this period does not shrink the 5.00 carry', J([line, row && row.remaining, walked(shrink)]));
}

console.log('6. Mutants');
const FORECAST_FILE = path.join(__dirname, '..', 'public', 'forecast.js');
const MATCHER_FILE = path.join(path.dirname(FORECAST_FILE), CARD_PURCHASE_MATCHING_SCRIPT);
const BILLS_FILE = path.join(path.dirname(FORECAST_FILE), FORECAST_BILLS_SCRIPT);
const TRAJECTORY_FILE = path.join(path.dirname(FORECAST_FILE), 'forecast-trajectory.js');
function compile(from, to, tag, file = FORECAST_FILE) {
  const source = readForecastSource(file);
  if (source.split(from).length !== 2) throw new Error('mutant anchor not found exactly once: ' + tag);
  const mod = new Module(FORECAST_FILE, module);
  mod.filename = FORECAST_FILE;
  mod.paths = Module._nodeModulePaths(path.dirname(FORECAST_FILE));
  if (file === FORECAST_FILE) {
    mod._compile(source.replace(from, to), file.replace(/\.js$/, '-' + tag + '.js'));
  } else {
    const dependency = new Module(file, mod);
    dependency.filename = file;
    dependency.paths = mod.paths;
    dependency._compile(source.replace(from, to), file);
    const localImport = './' + path.basename(file, '.js');
    const shippedRequire = mod.require.bind(mod);
    mod.require = name => name === localImport ? dependency.exports : shippedRequire(name);
    mod._compile(readForecastSource(FORECAST_FILE), FORECAST_FILE);
  }
  return mod.exports;
}
{
  // REPLACEMENT ANCHOR (TL ruling 12:45 PT Dec 19): the old anchor (`start === currentPeriodStart && previousPeriodStart && ...`)
  // no longer exists on WIP-45/47, where #2440 reads the preceding period's state in `if (previous && start <= currentPeriodStart)`.
  // This anchor switches that whole carry-forward block off: the same "carry removed" mutant as before, at its new home.
  // Hand value of what it must break: section 1 (20 of 25 paid) carries 5.00, so with the carry removed the Bills rows are 0
  // and the cash walk takes out 0.00 instead of 5.00; section 3 (nothing paid) carries 25.00, so the mutant leaves 0 lines
  // instead of 1 and 0 rows instead of one 25.00 row. The anchor is unique in the matcher source (compile() throws otherwise).
  const noCarry = compile('if (previous && start <= currentPeriodStart) {', 'if (false) {', 'no-carry', MATCHER_FILE);
  const m1 = withEngine(noCarry, () => run(world(pay(20, '2026-09-26'), OPTS)));
  ok(carriedRows(m1).length === 0 && walked(m1) === 0,
    'MUTANT (no carry): the 5.00 drops out of the walk and the Bills rows, which section 1 rejects', J([carriedRows(m1).length, walked(m1)]));
  const m1none = withEngine(noCarry, () => run(world([], OPTS)));
  ok(carriedLines(m1none).length === 0 && carriedRows(m1none).length === 0,
    'MUTANT (no carry): a wholly unpaid confirmed 25.00 minimum is forgiven at payday (0 lines, 0 rows), which section 3 rejects',
    J([carriedLines(m1none).length, carriedRows(m1none).length]));
  const m1later = withEngine(noCarry, () => run(world(pay(20, '2026-09-26'), { ...OPTS, asOf: '2026-10-20' })));
  ok(carriedLines(m1later).length === 0,
    'MUTANT (no carry): the 5.00 remainder is forgiven by the 10-16 period (0 lines), which section 4 rejects', J(carriedLines(m1later)));
  const ignorePaid = compile('const carried = event.carriedRemainder;', 'const carried = null;', 'ignore-paid', BILLS_FILE);
  const m2 = withEngine(ignorePaid, () => run(world([...pay(20, '2026-09-26'), ...pay(2, '2026-10-03')], OPTS)));
  ok(walked(m2) === 500, 'MUTANT (carry ignores this period\'s payments): the walk still takes 5.00 after 2.00 was paid (7.00 counted), which section 2 rejects',
    J(walked(m2)));
}

{
  const biweekly = x => { const o = x.data.plan.obligations[0]; delete o.date; o.frequency = 'biweekly'; o.anchor = '2026-09-25'; };
  const sharedId = compile("const id = row.obligationId + '#carried@' + row.carriedFrom;", 'const id = row.obligationId;', 'shared-id', BILLS_FILE);
  const m3 = withEngine(sharedId, () => run(world(pay(20, '2026-09-26'), { ...OPTS, asOf: '2026-10-09', edit: biweekly })));
  // Its 5.00 cap overwrites the 10-09 minimum's 25.00 cap. Both same-day rows then take 5.00; 10-23 still takes 25.00.
  ok(walked(m3) === 3500, 'MUTANT (carry shares the obligation\'s identity): the walk takes 5.00 + 5.00 + 25.00, which section 5b rejects',
    J(walked(m3)));
  const ownOnly = compile('!minimums.some(m => !m.carriedFrom)', '!minimums.length', 'carry-blocks-early-met', MATCHER_FILE);
  const m5 = withEngine(ownOnly, () => payDownCarry());
  ok(beyondCents(m5) === 4500, 'MUTANT (a carry switches early-met off): 45.00 beyond the minimum, 25.00 counted twice, which section 5c rejects',
    J(beyondCents(m5)));
  const noCap = compile('      if (cap) {\n        const key = date + \':\' + id;', '      if (false) {\n        const key = date + \':\' + id;', 'no-cap', BILLS_FILE);
  const m4 = withEngine(noCap, () => run(world(pay(20, '2026-09-26'), { ...OPTS, edit: x => { x.payload.accounts[3].balance = 3; } })));
  ok(walked(m4) === 500, 'MUTANT (no debt cap on the carry): cash takes out 5.00 with only 3.00 owing, which section 5b rejects', J(walked(m4)));
  const shrinkOnPay = compile('      let amount = due / 100;\n', '      let amount = (due - covered) / 100;\n', 'shrink-on-pay', BILLS_FILE);
  const m6 = withEngine(shrinkOnPay, () => run(world([...pay(20, '2026-09-26'), ...pay(5, '2026-10-03')], OPTS)));
  // The visible Bills row and the independent one-rule monetary authority
  // now have separate readers. Require both mutations to be detected,
  // and prove the row mutant alone cannot release cash any more.
  const dropPaidCash = compile('const before = line.beyond; line.off += rest;', 'const before = line.beyond; line.off += 0;', 'drop-paid-carry-cash', path.join(path.dirname(FORECAST_FILE), 'forecast-card-rule.js'));
  const m6Cash = withEngine(dropPaidCash, () => run(world([...pay(20, '2026-09-26'), ...pay(5, '2026-10-03')], OPTS)));
  ok(carriedRows(m6).every(r => cents(r.planned) !== 500) && cents(m6.period.balanceAfterDeductions) === 84500
    && carriedRows(m6Cash).some(r => cents(r.planned) === 500) && cents(m6Cash.period.balanceAfterDeductions) === 85000,
    'MUTANTS (paid carry row and its cash): both independent invariants must detect their own broken reader',
    J([carriedRows(m6).map(r => r.planned), m6.period.balanceAfterDeductions, carriedRows(m6Cash).map(r => r.planned), m6Cash.period.balanceAfterDeductions]));
  const ownId = compile('return row && row.carriedRemainder ? row.carriedRemainder.obligationId : row && row.id;', 'return row && row.id;', 'own-id', BILLS_FILE);
  const m7 = withEngine(ownId, () => run(world(pay(20, '2026-09-26'), OPTS)));
  ok(carriedRows(m7).every(r => r.stackBillPart === 'other'),
    'MUTANT (rows mapped to a plan obligation by their own id): the carry is split as "other", not its card\'s minimum, which section 7 rejects',
    J(carriedRows(m7).map(r => r.stackBillPart)));
  const anyPayment = compile('&& (m.payments || []).length && m.payments.every(part => part.confirmedNote);', ';', 'any-payment', MATCHER_FILE);
  const m9 = withEngine(anyPayment, () => run(world(payUnnamed(20, '2026-09-26'), OPTS)));
  ok(carriedLines(m9).length === 1,
    'MUTANT (any payment makes a carry): an unnamed transfer-to-card makes a 5.00 carry, which section 9 rejects', J(carriedLines(m9)));
  // ANCHOR RE-POINT (same mutant, same hand value 5.00 -> 3.00): WIP-45/47 added `&& !outsideClosePayment` to this guard; outsideClosePayment is
  // false in this world (no closeFunding), so removing the guard is still exactly 'any payment pays the carry'.
  const anyPayer = compile('if (minimum.carriedFrom && !confirmedNote && !outsideClosePayment) continue;', '', 'any-payer', MATCHER_FILE);
  const m10 = withEngine(anyPayer, () => run(world([...pay(20, '2026-09-26'), ...payUnnamed(2, '2026-10-03')], OPTS)));
  ok(carriedRows(m10).some(r => cents(r.remaining) === 300),
    'MUTANT (any payment pays the carry): an unnamed 2.00 transfer shrinks it to 3.00, which section 9 rejects', J(carriedRows(m10).map(r => r.remaining)));
  const noTrace = compile('    if (omissionTrace && Array.isArray(omissionTrace.items)) {\n      const carriedLines', '    if (false) {\n      const carriedLines', 'no-trace', TRAJECTORY_FILE);
  const m8 = withEngine(noTrace, () => absorbedWithUnknown());
  ok(!(m8['2026-10-05:travel#carried@2026-09-25'] > 0),
    'MUTANT (the carry left out of the omission trace): an unrelated unknown amount drops it from the debt walk, which section 8 rejects', J(m8));
}

console.log('10. Only a shortfall against a statement minimum rolls (Dale, #821 7551918654; #2379)');
{
  // The same 20-of-25 payment, but the 25 is a planned amount (no statement): nothing is carried, and the next period
  // publishes no minimum for the card. This replaces the earlier rule, pinned by section 1 before #2379, that an
  // estimated minimum's partial payment rolls once.
  const planned = run(plainWorld(pay(20, '2026-09-26'), OPTS));
  ok(carriedLines(planned).length === 0 && carriedRows(planned).length === 0,
    'a payment below a planned (not statement) amount carries nothing', J([carriedLines(planned), carriedRows(planned).length]));
  ok(walked(planned) === 0, 'and the cash walk takes nothing out for it', J(walked(planned)));
  const split = planned.period.stackSummary && planned.period.stackSummary.bills;
  ok(!split || !(split.cardMinimums || []).some(c => c.debtId === 'travelvisa'),
    'the Stack bills split publishes no minimum for the card in the next period', J(split && split.cardMinimums));
  // The same shortfall against a confirmed recurring payment row (the real shape): still nothing.
  const recurring = run(plainWorld(pay(20, '2026-09-26'), { ...OPTS, edit: x => { const b = x.data.plan.obligations[0];
    b.confidence = 'confirmed'; b.frequency = 'monthly'; b.day = 25; b.firstDue = '2026-09-25'; b.lastDue = '2026-11-25'; } }));
  ok(carriedLines(recurring).length === 0 && carriedRows(recurring).length === 0,
    'a payment below a confirmed recurring payment amount carries nothing', J(carriedLines(recurring)));
}

console.log(`\n${failures ? 'FAIL' : 'PASS'} card remainder rolls once (${checks - failures}/${checks})`);
if (failures) process.exit(1);
