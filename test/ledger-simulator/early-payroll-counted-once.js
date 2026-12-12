'use strict';

// #2479 (Dot's FINISH, #2307 7660662760; plan 7660571661). A paycheque that an identity already links to its occurrence, posted BEFORE that
// occurrence's date, is inside a recorded payday opening taken on the occurrence's morning. The period close adds the occurrence's income
// again, so the early twin closes one whole paycheque above the on-time twin on the same bank cash. The repair attaches the one uniquely
// linked, posted receipt as the occurrence's early leg (the leg every held early credit already carries), so the existing membership and
// overlap reader (earlyReceiptSeedOverlap) removes only what the exact opening provably holds at the close and at the carry. Nothing else
// moves: the income row, its date and settlement, Surplus, Balance After Deductions and the saved (lookback) periods read as before.
//
// Invented household from test/acceptance/harness.js, through the real observer (Live.fromObservation via H.dataOf) and Forecast.recommend.
// Biweekly 1400 payroll from 2026-10-09 into Bills; the recorded opening is the 2026-10-09 payday snapshot; the page is read on 2026-10-24
// (period 2026-10-23..11-05). Expected figures are hand arithmetic from the invented inputs:
//   Bills holds 3800 on the read day in every twin. On time (posted 10-23, after the snapshot morning): opening 1100 + paycheque 1400 = 2500.
//   Early (posted 10-20, 10-21 or 10-22): the snapshot morning already holds it: opening 2500, add 0, close 2500. Before the repair it added
//   the paycheque again: 3900.
// Controls that must NOT change (each equals the reading before the repair): no early identity rule, a pending early credit, two competing
// credits, a receipt into an account outside the household opening, a missing packet and a duplicated packet row. Nothing is guessed: where
// the link is not unique no cents are removed.
//
// SCOPE: this proves the Budget period waterfall close (the one the page prints). The Savings planning chain (next-period sweep, in
// forecast-savings.js) reads the same receipt through its own inclusion reconciliation and stays withheld for the early twin exactly as it
// did before; that is a separate outcome and is not claimed here.
const assert = require('node:assert/strict');
const Module = require('node:module');
const H = require('../acceptance/harness');
const F = require('../../public/forecast.js');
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

  // Controls: each reads exactly as it did before the repair (hand-checked against main on 64edfb27).
  const same = (label, got, want) => assert.deepEqual(got, want, label);
  const noRule = read(world('2026-10-20', { rule: false }));
  same('no early identity rule: unchanged (relied upon, close 2500)', [noRule.opening, noRule.added, noRule.close, noRule.row], [2500, 0, 2500, ROW_RELIED]);
  const pending = read(world('2026-10-20', { pending: true }));
  same('a pending early credit: the close stays withheld', [pending.opening, pending.close, pending.closeWithheld, pending.row], [null, null, true, ROW_RELIED]);
  const ambiguous = read(world(['2026-10-20', '2026-10-21']));
  same('two competing early credits: nothing is claimed, unchanged', [ambiguous.opening, ambiguous.added, ambiguous.close, ambiguous.row], [3900, 0, 3900, ROW_RELIED]);
  const other = read(world('2026-10-20', { account: 'savings' }));
  same('a receipt into an account outside the household opening: added in full, as on time', [other.opening, other.added, other.close, other.row], [1100, PAY, 2500, ROW_PAID]);
  const missing = read(world('2026-10-20'), { packet: 'missing' });
  same('no packet: no cents are removed, unchanged', [missing.opening, missing.added, missing.close], [2500, PAY, 3900]);
  const duplicate = read(world('2026-10-20'), { packet: 'duplicate' });
  same('a duplicated receipt row: the link is not unique, no cents are removed, unchanged', [duplicate.opening, duplicate.added, duplicate.close], [2500, PAY, 3900]);

  // Mutants: each way to break the repair turns the twin red.
  const early = world('2026-10-20');
  const noLeg = mutant("row.earlyReceiptLegs = [{ date: tx.date,", "row.earlyReceiptLegsUnused = [{ date: tx.date,", 'drop the leg');
  assert.equal(read(early, { engine: noLeg }).close, 3900, 'mutant (no leg attached): the early twin doubles again');
  const afterOnly = mutant('if (!tx || !(tx.date < row.date)) continue;', 'if (!tx || !(tx.date > row.date)) continue;', 'only a later receipt');
  assert.equal(read(early, { engine: afterOnly }).close, 3900, 'mutant (a leg only for a later receipt): the early twin doubles again');
  const noLink = mutant("const entry = singleIdentityIncomeReceipt(row.id, row.date, packet, addDays(row.date, -100), asOf);", "const entry = null;", 'no unique link');
  assert.equal(read(early, { engine: noLink }).close, 3900, 'mutant (the unique-link proof dropped): the early twin doubles again');
  const wrongSeed = mutant("pending: false, account: earlyReceiptLegAccount(tx) }];", "pending: false, account: null }];", 'unknown account');
  assert.equal(read(early, { engine: wrongSeed }).closeWithheld, true, 'mutant (account unknown): membership is unproven and the close is withheld, never doubled');
  console.log('PASS early payroll counted once: twins, controls and mutants');
}
module.exports = { proveEarlyPayrollCountedOnce };
if (require.main === module) proveEarlyPayrollCountedOnce().then(() => {}, e => { console.error(e); process.exit(1); });
