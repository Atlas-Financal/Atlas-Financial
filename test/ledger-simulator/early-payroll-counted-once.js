'use strict';

// #2479 (Dot's FINISH, #2307 7660662760; plan 7660571661). A paycheque that an identity already links to its occurrence, posted BEFORE that
// occurrence's date, is inside a recorded payday opening taken on the occurrence's morning. Counting it again would inflate the close
// by one paycheque. Check the receipt against the opening without adding a second calendar leg.
// Scheduled Income, Surplus and Balance After Deductions keep their own evidence.
//
// Invented household from test/acceptance/harness.js, through the real observer (Live.fromObservation via H.dataOf) and Forecast.recommend.
// Biweekly 1400 payroll from 2026-10-09 into Bills; the recorded opening is the 2026-10-09 payday snapshot; the page is read on 2026-10-24
// (period 2026-10-23..11-05). Expected figures are hand arithmetic from the invented inputs:
//   Bills holds 3800 on the read day in every twin. On time (posted 10-23, after the snapshot morning): opening 1100 + paycheque 1400 = 2500.
//   Early (posted 10-20, 10-21 or 10-22): the snapshot morning already holds it: opening 2500, add 0, close 2500. Before the repair it added
//   the paycheque again: 3900.
// Evidence controls include no early identity rule, a pending early credit, two competing
// credits, a receipt into an account outside the household opening, a missing packet and a duplicated packet row. Nothing is guessed: where
// the link is not unique no cents are removed.
//
// The next-period controls also check the Budget sweep and Savings carry.
const assert = require('node:assert/strict');
const Module = require('node:module');
const H = require('../acceptance/harness');
const F = require('../../public/forecast.js');
const nextPeriod = require('./early-payroll-next-period-world');
const { loadStackPage } = require('../lib/budget-page-harness');
const { readForecastEngineSource, compileForecastEngineSource } = require('../lib/engine-source');

const EARLY = 'covers-early-or-due-on-or-before-posting';
const AS = '2026-10-24';
const PAY = 1400;

function world(post, { rule = true, account = null, pending = false } = {}) {
  const w = H.baseWorld(AS);
  w.accounts = w.accounts.filter(a => !a.held);
  const savings = w.accounts.find(a => a.id === 'savings');
  savings.reserve = false; savings.role = 'household-cash'; savings.value = 0;
  w.accounts.find(a => a.id === 'chequing-a').value = 3800;
  w.accounts.find(a => a.id === 'chequing-b').value = 100;
  w.budget = [];
  w.windowStart = '2026-10-01';
  w.planPatch = plan => {
    plan.opening = { asOf: '2026-10-09', representedEvents: [] };
    for (const row of plan.startingCash.breakdown) {
      row.value = row.id === 'chequing-a' ? 1000 : row.id === 'savings' ? 0 : 100;
      row.evidenceDate = '2026-10-09';
    }
  };
  w.transactions = [H.lm({ date: '2026-10-09', amount: -PAY, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' })];
  for (const date of [].concat(post)) {
    w.transactions.push(H.lm({ date, amount: -PAY, category: 'Payroll', account: account || 'chequing-a', payee: 'Invented employer', pending }));
  }
  w.identityRules = w.identityRules.map(r => (r.eventId === 'payroll' && rule
    ? { ...r, postingDateRule: EARLY, earlyPayLookaheadDays: 3, ...(account ? { atlasAccountId: account } : {}) } : r));
  return w;
}

// One reading of the active period: the cash walk's terms, the income row, and the figures that must not move.
function read(w, { engine = F, packet: mode = 'served' } = {}) {
  const { data, packet, error } = H.dataOf(w);
  assert.ok(!error, 'the invented observation is applied');
  let actuals = packet;
  if (mode === 'missing') actuals = null;
  if (mode === 'duplicate-entry') actuals = { ...packet, representedActuals: packet.representedActuals.concat(packet.representedActuals.filter(e => e.date === '2026-10-23')) };
  if (mode === 'duplicate') actuals = { ...packet, transactions: packet.transactions.concat(packet.transactions.filter(t => t.date === '2026-10-20')) };
  const advice = engine.recommend(data.plan, AS, { debts: data.debts, targetBuffer: 0, currentPeriodActuals: actuals });
  const view = advice.payPeriodViews.find(v => v.role === 'active');
  assert.ok(view, 'the active period is published');
  const row = (view.income || [])[0] || {};
  const terms = view.plannedPeriodCloseTerms || {};
  return { opening: view.opening, added: terms.incomeAdded, close: view.plannedPeriodClose, closeWithheld: view.plannedPeriodClose == null,
    row: [row.settlement, row.status, row.alreadyInCash, row.actual], surplus: view.stackSummary.surplus.amount, bad: view.balanceAfterDeductions };
}
const ROW_PAID = ['represented', 'received', true, -PAY];
const ROW_RELIED = ['relied-upon', 'relied-upon', false, null];

// The mutants: the same engine with one line of the repair changed (an anchor that must occur exactly once).
function mutant(from, to, label) {
  const source = readForecastEngineSource();
  const parts = source.split(from);
  assert.equal(parts.length, 2, 'mutant anchor occurs exactly once: ' + label);
  return compileForecastEngineSource(parts.join(to), module, require.resolve('../../public/forecast.js').replace(/\.js$/, '-mutant.js'));
}

async function proveEarlyPayrollCountedOnce() {
  const onTime = read(world('2026-10-23'));
  assert.deepEqual([onTime.opening, onTime.added, onTime.close], [1100, PAY, 2500], 'control: on time reads opening 1100 + paycheque 1400 = 2500');
  assert.deepEqual(onTime.row, ROW_PAID);

  // The twins: the close is the on-time close, the paycheque is added only when the opening does not hold it, and nothing else moves.
  for (const [label, date] of [['1 day early', '2026-10-22'], ['2 days early', '2026-10-21'], ['3 days early', '2026-10-20']]) {
    const early = read(world(date));
    assert.deepEqual([early.opening, early.added, early.close], [2500, 0, 2500], label + ': the opening already holds the pay, nothing is added again, close 2500');
    assert.equal(early.close, onTime.close, label + ': the close equals the on-time close');
    assert.deepEqual(early.row, onTime.row, label + ': the income row, its date and settlement are unchanged');
    assert.equal(early.surplus, onTime.surplus, label + ': Surplus is unchanged');
    assert.equal(early.bad, onTime.bad, label + ': Balance After Deductions is unchanged');
  }

  // Keep independent income evidence when a dependent cash projection is unavailable.
  const same = (label, got, want) => assert.deepEqual(got, want, label);
  const noRule = read(world('2026-10-20', { rule: false }));
  same('no early identity rule: unchanged (relied upon, close 2500)', [noRule.opening, noRule.added, noRule.close, noRule.row], [2500, 0, 2500, ROW_RELIED]);
  const pending = read(world('2026-10-20', { pending: true }));
  same('a pending early credit: the close stays withheld', [pending.opening, pending.close, pending.closeWithheld, pending.row], [null, null, true, ROW_RELIED]);
  const ambiguous = read(world(['2026-10-20', '2026-10-21']));
  same('two competing early credits: nothing is claimed, unchanged', [ambiguous.opening, ambiguous.added, ambiguous.close, ambiguous.row], [3900, 0, 3900, ROW_RELIED]);
  const other = read(world('2026-10-20', { account: 'savings' }));
  same('Savings is outside the chequing pool. Keep Income but withhold the dependent close',
    [other.opening, other.added, other.close, other.row], [1100, undefined, null, ROW_PAID]);
  assert.equal(other.surplus, onTime.surplus);
  assert.equal(other.bad, onTime.bad);
  const missing = read(world('2026-10-20'), { packet: 'missing' });
  same('no packet: no cents are removed, unchanged', [missing.opening, missing.added, missing.close], [2500, PAY, 3900]);
  // Missing proof is not invented: with no packet nothing is known, so the reading is the unchanged fallback (the paycheque is added from the
  // plan, never removed). A duplicated receipt row is different: the observer DID record the receipt for this occurrence, so the receipt is
  // qualified but cannot be proved unique; the dependent close is withheld rather than adding it again.
  const duplicate = read(world('2026-10-20'), { packet: 'duplicate' });
  same('a duplicated receipt row: qualified but not unique, the close is withheld, never doubled', [duplicate.opening, duplicate.close, duplicate.closeWithheld, duplicate.row], [2500, null, true, ROW_PAID]);

  // Mutants: each way to break the repair turns the twin red.
  const early = world('2026-10-20');
  const noLeg = mutant('matchedEarlyPayrollOverlap(row, legSeed, currentPeriodActualsPacket(opts))',
    'null', 'drop the link to the opening');
  assert.equal(read(early, { engine: noLeg }).close, 3900, 'lost link doubles the salary');
  const afterOnly = mutant('day >= row.date || entry.pending === true', 'day <= row.date || entry.pending === true', 'reverse timing');
  assert.equal(read(early, { engine: afterOnly }).close, null, 'reversed timing rejects the real early receipt');
  const noLink = mutant('singleIdentityIncomeReceipt(row.id, row.date, packet, day, day) !== entry', 'false', 'ignore duplicate receipt');
  assert.equal(read(early, { engine: noLink, packet: 'duplicate' }).close, 2500, 'bypassing uniqueness wrongly accepts the duplicate');
  const wrongSeed = mutant('const account = earlyReceiptLegAccount(tx);\n    const cents = savingsCents(entry.actual, true);',
    'const account = null;\n    const cents = savingsCents(entry.actual, true);', 'unknown account');
  assert.equal(read(early, { engine: wrongSeed }).closeWithheld, true, 'unknown account withholds the dependent close');
  const noSettlementGuard = mutant("row?.id !== 'payroll' || (row.settlement !== 'represented' && row.settlement !== 'relied-upon')",
    "row?.id !== 'payroll' || row.settlement === 'represented'", 'reject the qualified occurrence');
  assert.equal(read(early, { engine: noSettlementGuard }).close, 3900, 'rejecting the represented occurrence doubles the close');
  const wrongAmount = mutant('leg.cents !== savingsCents(row.actual, true)',
    'leg.cents !== savingsCents(row.actual, true) + 1', 'wrong calendar amount');
  assert.equal(read(early, { engine: wrongAmount }).close, null, 'a one-cent discrepancy withholds the close');
  assert.equal(read(world('2026-10-20', { rule: false }), { engine: noSettlementGuard }).close, 2500,
    'the unlinked control keeps its original close');
  const noFallback = mutant('if (overlap.unproven) earlyReceiptUnproven = true;', '', 'ignore unresolved evidence');
  assert.equal(read(world('2026-10-20'), { engine: noFallback, packet: 'duplicate' }).close, 3900, 'mutant (the unproven leg dropped): the duplicated row doubles again');

  // The identity window is the observer's: the helper reads the one representedActuals entry the observer already linked by id and date, and
  // the 100-day start (Forecast's own furthest salary run-up, SCHEDULED_INCOME_RUN_UP_MAX_DAYS; the observer's own look-back is 62) only
  // bounds the receipt's date. A receipt 60 days before the occurrence (inside the observer's reach) is the only kind a link can name, and a
  // credit the observer did not link is never attached: two otherwise identical credits give no leg at all.
  const farEarly = read(world('2026-10-05'));
  assert.deepEqual([farEarly.added, farEarly.close, farEarly.row], [PAY, 2500, ROW_RELIED], 'a receipt outside the early-pay look-ahead is not linked by the observer: the row stays relied upon, no leg is attached, the reading is the unchanged one');

  // Two recorded entries for the one occurrence. The observer itself refuses to represent such an occurrence (the two-competing-credits control
  // above reads relied upon), so this is pinned at the served path: if a packet still carried two entries, the row is represented and the
  // opening already holds the receipt, so the dependent close is withheld, never doubled. A missing packet stays the distinct unchanged read.
  const twoEntries = read(world('2026-10-20'), { packet: 'duplicate-entry' });
  same('two recorded entries for the occurrence: represented, but not unique, the close is withheld', [twoEntries.opening, twoEntries.close, twoEntries.closeWithheld, twoEntries.row], [2500, null, true, ROW_PAID]);
  const noUnprovenForTwo = mutant('if (!early) return null;', 'if (!early || entries.length > 1) return null;', 'skip duplicate entries');
  assert.equal(read(world('2026-10-20'), { engine: noUnprovenForTwo, packet: 'duplicate-entry' }).close, 3900, 'mutant (two entries skipped): the early twin doubles again');

  // The NEXT period (the Budget next opening, the carry and the sweep), one invented savings-pool household read through the real observer.
  const ctl = nextPeriod.run(null, { bills: 2500 });  // the next occurrence not yet posted: the ambiguous (held) twin below is NOT a parity pass
  assert.deepEqual([ctl.p3Opening, ctl.p3Sweep, ctl.c3Stock, ctl.c3OpCash, ctl.c4Stock, ctl.c4Total], [1500, 2500, 1500, 2500, 4000, 5000], 'control: next opening 1500, sweep 2500, carry 1500 + 2500, later stock 4000, total 5000');
  const held = nextPeriod.run('2026-10-14', { bills: 3500 });
  assert.equal(held.p3Close, null, 'an early receipt for the NEXT occurrence, held To confirm (not an accepted row), on the unmodified head: the dependent close is withheld');
  assert.ok(/early-receipt-membership-unproven/.test(held.p3Reason), 'the withholding names its reason');
  assert.ok([held.p3Opening, held.p3Sweep, held.c3Stock, held.c3OpCash, held.c4Stock, held.c4Total].every(v => !Number.isFinite(v)), 'its next opening, sweep and carry are withheld, never one paycheque too high');
  assert.deepEqual(held.p3Legs, [null], 'the withheld receipt adds no calendar leg');
  // The QUALIFIED pair: the same household read on 2026-10-20, whose active period (10-16) occurrence the identity accepts, posted on time
  // (10-16) or early (10-14 or 10-13). Bills holds 3500 either way (500 plus three paycheques).
  const qOn = nextPeriod.run('2026-10-16', { bills: 3500, asOf: '2026-10-20' });
  assert.deepEqual([qOn.active.opening, qOn.active.close, qOn.active.row[0], qOn.active.legs[0]], [2500, 3500, 'represented', null], 'qualified on time: opening 2500 + paycheque 1000 = close 3500');
  assert.deepEqual([qOn.next.opening, qOn.next.sweep, qOn.next.close], [2500, 3500, 3500], 'qualified on time: Budget next opening 2500, sweep 3500, next close 3500');
  assert.equal(qOn.savingsInclusionUnreconciled, false, 'qualified on time: the Savings planning basis reconciles income and receipts');
  for (const date of ['2026-10-14', '2026-10-13']) {
    const q = nextPeriod.run(date, { bills: 3500, asOf: '2026-10-20' });
    assert.deepEqual([q.active.opening, q.active.close, q.active.row[0]], [3500, 3500, 'represented'], date + ' qualified early: the snapshot holds the pay, the active close is the on-time close 3500, nothing is added again');
    assert.equal(q.active.legs[0] ?? null, null, date + ' early receipt stays private to the close');
    assert.deepEqual(q.next, qOn.next, date + ' same qualified calendar projection as on payday');
    assert.equal(q.savingsInclusionUnreconciled, false);
    assert.deepEqual([q.c4Stock, q.c4Total], [1500, 5000]);
  }
  // Exercise the Budget page inputs separately from the calendar-only
  // projection above. Bills holds 500 + three 1000 deposits. The full
  // 3500 moves to the existing 500 pot, then one new 1000 pay arrives.
  for (const date of ['2026-10-16', '2026-10-15', '2026-10-14', '2026-10-13']) {
    const page = nextPeriod.run(date, { bills: 3500, asOf: '2026-10-20', budget: true });
    assert.equal(page.moneyMovementPermission, 'not-granted');
    assert.equal(page.fundingStatus, date === '2026-10-16' ? 'ready' : 'unavailable',
      'planning proof alone never upgrades the separate funding decision');
    if (date === '2026-10-14' || date === '2026-10-16') {
      const stack = await loadStackPage({ data: page.data });
      assert.equal(stack.status(), 'rendered');
      assert.equal(stack.selectedKey(), '2026-10-16');
      const views = stack.context().recommendation.payPeriodViews;
      const active = views.find(v => v.start === '2026-10-16');
      const next = views.find(v => v.start === '2026-10-30');
      assert.deepEqual([active.plannedPeriodClose, active.paydaySweep, active.stackSummary.income.total.amount],
        [3500, 3500, 1000], 'the page sweeps the existing remainder once');
      assert.equal(stack.selectPeriod(next.start), '2026-10-30');
      assert.deepEqual([next.opening, next.plannedPeriodClose, next.stackSummary.income.total.amount],
        [0, 1000, 1000], 'the next period starts clear and counts the new pay once');
      assert.equal(stack.errors.length, 0);
    }
    assert.deepEqual([page.active.close, page.p3Sweep, page.next.opening, page.next.close, page.c4Stock, page.c4Total],
      [3500, 3500, 0, 1000, 4000, 5000], date + ' one receipt, one Bills sweep, conserved combined cash');
  }
  // A salary posted Oct 14 is already in the Oct 16 bank opening.
  // Roll the plan start across the posting without changing the bank stock.
  for (const [openingDay, openingBills] of [['2026-10-13', 100], ['2026-10-15', 1100], ['2026-10-16', 1100]]) {
    const result = nextPeriod.run('2026-10-14', {
      asOf: '2026-10-20', budget: true, openingDay, openingBills, bills: 1100,
    });
    const stack = await loadStackPage({ data: result.data });
    assert.equal(stack.status(), 'rendered');
    const v = stack.context().recommendation.payPeriodViews.find(row => row.start === '2026-10-16');
    const salary = v.income.find(row => row.id === 'payroll');
    assert.deepEqual([salary.status, salary.actual, salary.settlement], ['received', -1000, 'represented']);
    assert.deepEqual([v.opening, v.incomeAdded, v.plannedPeriodClose, v.stackSummary.income.total.amount],
      [1100, 0, 1100, 1000], openingDay + ' the same receipt contributes to Income once and adds no cash');
    assert.equal(result.fundingStatus, 'unavailable');
    assert.equal(result.moneyMovementPermission, 'not-granted');
  }
  const sameDay = { asOf: '2026-10-20', budget: true, openingDay: '2026-10-16', openingBills: 100 };
  const sameDayPosted = nextPeriod.run('2026-10-16', { ...sameDay, bills: 1100 });
  assert.deepEqual([sameDayPosted.active.opening, sameDayPosted.active.close], [100, 1100]);
  const variable = nextPeriod.run('2026-10-14', { ...sameDay, openingBills: 1237.24, bills: 1237.24, amount: 1137.24 });
  assert.deepEqual([variable.active.close, variable.active.opening], [1237.24, 1237.24]);
  const spentDown = nextPeriod.run('2026-10-14', { ...sameDay, bills: 100 });
  assert.deepEqual([spentDown.active.opening, spentDown.active.close, spentDown.p3Sweep], [100, 100, 100]);
  for (const alter of [
    p => { delete p.representedActuals.find(r => r.date === '2026-10-16').transactionId; },
    p => {
      const receipt = p.representedActuals.find(r => r.date === '2026-10-16');
      delete receipt.postedOn;
      delete receipt.transactionId;
    },
    p => { p.transactionWindow.truncated = true; },
    p => { p.transactionWindow.startDate = '2026-10-15'; },
    p => { p.transactionWindow.endDate = '2026-10-21'; },
    (p, t) => { t.coverageCurrencyConflict = true; },
    (p, t) => { p.transactions.push({ ...t }); },
  ]) {
    const uncertain = nextPeriod.run('2026-10-14', { ...sameDay, bills: 100, alter });
    assert.notEqual(uncertain.active.row[0], 'represented');
    assert.deepEqual([uncertain.active.close, uncertain.p3Sweep, uncertain.fundingStatus], [null, null, 'unavailable']);
    assert.deepEqual(uncertain.currentFunding, [null, null, null]);
    assert.equal(uncertain.stock, 500);
  }
  // The current salary posted before this window. An identical deposit
  // in the window belongs to NEXT payday and cannot replace its receipt.
  for (const currentDate of ['2026-10-14', '2026-10-16']) {
    for (const nextAmount of [1000, 950, 1050]) {
      const paired = nextPeriod.run(currentDate, { asOf: '2026-10-29', bills: 3500 + nextAmount, budget: true, nextAmount });
      const receipts = paired.data.liveOverlay.currentPeriodActuals.representedActuals.filter(r => r.id === 'payroll');
      assert.deepEqual(receipts.slice(-2).map(r => [r.date, r.postedOn, r.actual]),
        [['2026-10-16', currentDate, -1000], ['2026-10-30', '2026-10-28', -nextAmount]]);
      assert.notEqual(receipts.at(-2).transactionId, receipts.at(-1).transactionId);
      assert.equal(paired.fundingStatus, 'unavailable', 'a later payday cannot authorize current funding');
      assert.deepEqual(paired.currentFunding, [null, null, null]);
      assert.deepEqual([paired.stock, paired.backing, paired.moneyMovementPermission], [500, 'ready', 'not-granted']);
      assert.deepEqual([paired.active.close, paired.p3Sweep, paired.next.opening], [3500, null, null]);
      const stack = await loadStackPage({ data: paired.data });
      assert.equal(stack.status(), 'rendered');
      const advice = stack.context().recommendation;
      const active = advice.payPeriodViews.find(v => v.start === '2026-10-16');
      assert.deepEqual([active.stackSummary.income.total.amount, active.stackSummary.surplus.amount,
        active.plannedPeriodClose, active.paydaySweep, advice.savingsFunding.period.availableNow],
        [1000, 1000, 3500, null, null], 'independent income and close survive the funding hold');
      assert.equal(stack.errors.length, 0);
    }
  }
  // The direct funding reader has no optional planning context. It must
  // enforce the same receipt identity rule even if the amounts still tie.
  const direct = data => F.savingsDailyFunding(data.plan, data.debts, data.meta.asOf, F.budgetRecommendInputs(data));
  const baseline = nextPeriod.run('2026-10-16', { asOf: '2026-10-29', bills: 3500, budget: true });
  assert.equal(direct(baseline.data).period.availableNow, 1000, 'ordinary current receipt still qualifies');
  for (const [label, change] of [
    ['unchanged', () => {}],
    ['missing receipt ID', entry => { delete entry.transactionId; }],
    ['next receipt ID', (entry, entries) => { entry.transactionId = entries.at(-1).transactionId; }],
    ['duplicate receipt', (entry, entries) => { entries.push({ ...entry }); }],
    ['missing assignment', (entry, entries) => { entries.splice(entries.indexOf(entry), 1); }],
  ]) {
    const paired = nextPeriod.run('2026-10-14', {
      asOf: '2026-10-29', bills: 4500, budget: true, nextAmount: 1000,
      alter(packet) {
        const entries = packet.representedActuals;
        change(entries.find(e => e.date === '2026-10-16'), entries);
      },
    });
    const funding = direct(paired.data);
    assert.equal(funding.status, 'unavailable', label);
    assert.equal(funding.period.availableNow, null, label);
    assert.equal(funding.stock.amount, 500, label);
    assert.equal(paired.p3Sweep, null, label);
  }
  // Once the second payday starts, its already posted deposit is in
  // Bills exactly once. No transfer has actually been made in this fixture.
  const rolled = nextPeriod.run('2026-10-14', { asOf: '2026-10-30', bills: 4500, budget: true, nextAmount: 1000 });
  assert.deepEqual([rolled.next.opening, rolled.next.close, rolled.stock], [4500, 4500, 500]);
  // A shorter or contradictory window cannot prove that the debit-free
  // Bills stock contains the early pay. Earlier deposits are never substitutes.
  for (const [label, alter] of [
    ['late start', p => { p.transactionWindow.startDate = '2026-10-15'; }],
    ['future coverage', p => { p.transactionWindow.endDate = '2026-10-21'; }],
    ['truncated', p => { p.transactionWindow.truncated = true; }],
    ['more pages', p => { p.transactionWindow.hasMore = true; }],
    ['incomplete', p => { p.transactionWindow.complete = false; }],
    ['conflicting currency', (p, t) => { t.coverageCurrencyConflict = true; }],
    ['duplicate row', (p, t) => { p.transactions.push({ ...t }); }],
    ['competing claim', (p, t) => { p.representedActuals.push({ id: 'other', date: t.date, transactionId: t.id }); }],
  ]) {
    const held = nextPeriod.run('2026-10-14', { bills: 3500, asOf: '2026-10-20', budget: true, alter });
    assert.equal(held.next.opening, null, label);
    assert.equal(held.p3Sweep, null, label);
  }
  console.log('PASS early payroll counted once: twins, controls and mutants');
}
module.exports = { proveEarlyPayrollCountedOnce };
if (require.main === module) proveEarlyPayrollCountedOnce().then(() => {}, e => { console.error(e); process.exit(1); });
