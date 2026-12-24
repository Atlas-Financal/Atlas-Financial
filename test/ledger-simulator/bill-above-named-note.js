'use strict';

// #1698 / #1740 (OD-071 rank 1; OD-076 simulator case): a bill paid above
// 1.5 times its plan, carrying Grok Bot's deliberate `bill paid: <item name>`
// note naming the bill, is that bill's one payment (Grok Bot, rule 17, Plan #6
// thread, ts 1795922955.712329; T3's record on #1740). Simulator household,
// seed 73, as of day 3 (Oct 12): the simulator's own `bill-above` debit (twice
// the kiln bill, from the Bills account, payee "Invented kiln"), with the
// note added and the kiln rule naming its item. Everything else is the
// simulator's.
//
// The oracle is the journal: one debit of 2 x plan leaves cash once. On the
// clean reading the kiln bill deducts its plan; with the noted debit the
// Surplus after deductions falls by the excess (debit - plan) only, the debit
// is in no Budget row, and the bill row counts the posted amount and, since
// PATCH-TICK (WIP-35), carries the paid check (it had none without the
// `bill verified` line before). Counted twice (the old
// behaviour) would take the whole debit off as well as the plan.
//
// #2097 uses the same journal debit with a different source of proof: the
// posted recurring_id plus the exact bill verified tag. Under Rule 17 the
// linked note can be blank. Neither field alone lifts the amount bound.
const assert = require('node:assert/strict');
const Forecast = require('../../public/forecast');
const { world, date } = require('./household');
const { build } = require('./habits');
const { observation } = require('./replay');

const SEED = 73;
const DAY = 3;
const ITEM = 'Invented kiln';

function inputWithItem(events) {
  const input = world(SEED, DAY, events);
  const kiln = input.identity.rules.find((rule) => rule.eventId === 'kiln');
  assert.ok(kiln, 'the simulator household has its kiln bill rule');
  kiln.lunchMoneyItemNames = [ITEM];
  return input;
}

function notedAboveRange() {
  const event = build(SEED, 'bill-above', DAY);
  assert.equal(event.rows.length, 1, 'the simulator bill-above habit is one debit');
  delete event.rows[0].raw;
  delete event.rows[0].tags;
  event.rows[0].notes = 'bill paid: ' + ITEM;
  return event;
}

async function read(events) {
  const reading = await observation(SEED, DAY, events, null, inputWithItem(events));
  assert.ok(reading.qualified, 'the #1740 case needs a qualified simulator observation');
  const data = reading.data;
  const advice = Forecast.recommend(data.plan, data.meta.asOf, Forecast.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find((v) => v.role === 'active');
  const kiln = (view.bills || []).find((b) => b.id === 'kiln' && b.date === date(DAY));
  assert.ok(kiln, 'the kiln occurrence is in the active pay period');
  const ids = new Map(reading.join.map((r) => [r.localId, Number(r.transactionId)]));
  const budgeted = (view.householdBudget || []).flatMap((b) => (b.recon || []).map((r) => ids.get(r.id)));
  return {
    surplus: Math.round(view.stackSummary.surplus.amount * 100),
    kiln,
    planCents: Math.round(Math.abs(kiln.planned ?? kiln.amount) * 100),
    budgeted,
  };
}

async function proveBillAboveNamedNote() {
  const clean = await read([]);
  assert.ok(clean.kiln.status !== 'PAID', 'control: on the clean reading the kiln bill is still due at its plan');
  const event = notedAboveRange();
  const debit = event.rows[0];
  assert.equal(debit.cents, 2 * clean.planCents, 'the simulator debit is twice the plan, above the 1.5x range');
  const noted = await read([event]);
  assert.ok(!noted.budgeted.includes(debit.id),
    'the noted above-range bill debit is in no Budget row (not in Other spending)');
  assert.equal(noted.kiln.status, 'PAID', 'the noted debit links to the kiln occurrence');
  assert.equal(Math.round(noted.kiln.stackBillAmount * 100), debit.cents,
    'the occurrence counts the posted amount, so the excess above the plan stays counted');
  // SWITCH2i re-point (candidate WIP-35; owner decision PATCH-TICK, TL ruling 2026-12-18): a posted payment of another amount than the plan is paid too
  // when the Bills figures already count the posted amount (this row counts it, asserted just above), so the check stands beside what was paid
  // even without the exact bill verified line. Was: no paid check without that line. Every amount, status and Surplus assertion is unchanged.
  assert.equal(noted.kiln.stackBillPaid, true, 'a posted payment of another amount, counted at the posted amount, earns the paid check (PATCH-TICK)');
  assert.equal(noted.surplus, clean.surplus - (debit.cents - clean.planCents),
    'Surplus falls by the excess only: the debit and the bill count once (old behaviour: by the whole debit as well)');
  const proven = await read([build(SEED, 'bill-above', DAY)]);
  assert.equal(proven.kiln.stackBillPaid, true, 'confirmed native link earns the paid check');
  assert.equal(proven.kiln.remaining, 0, 'confirmed native link settles the occurrence in full');
  assert.equal(Math.round(proven.kiln.stackBillAmount * 100), debit.cents, 'actual includes the excess, uncapped');
  assert.ok(!proven.budgeted.includes(debit.id), 'confirmed native link removes the debit from Other spending');
  assert.equal(proven.surplus, clean.surplus - (debit.cents - clean.planCents), 'journal cost deducted once');
  for (const missing of ['raw', 'tags']) {
    const incomplete = build(SEED, 'bill-above', DAY);
    delete incomplete.rows[0][missing];
    const refused = await read([incomplete]);
    assert.notEqual(refused.kiln.status, 'PAID', 'below the native admission threshold without ' + missing);
    assert.equal(refused.kiln.stackBillPaid, false);
    assert.ok(refused.budgeted.includes(debit.id), 'unproved amount or identity leaves the debit in Other');
  }
  return { surplusClean: clean.surplus, surplusNoted: noted.surplus, debit: debit.cents, plan: clean.planCents };
}

module.exports = { proveBillAboveNamedNote };

if (require.main === module)
  proveBillAboveNamedNote().then(
    (r) => console.log('#1740 bill above range with the named note: counted once', JSON.stringify(r)),
    (e) => {
      console.error(e.stack);
      process.exitCode = 1;
    }
  );
