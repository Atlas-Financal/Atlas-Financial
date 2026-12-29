'use strict';

// An unknown credit into Bills beside other rows of the same amount. An equal amount proves nothing: outside money never counts as the
// household's own top-up. Money that came in and went out of Bills again added no cash, so it is not ignored a second time.
//
// Hand values, the world of second-earner-pay-by-payer (seed 73), read Fri 2026-10-16. Nothing: cap 1,530, amount to move 128.90,
// Surplus 2,932.06. A 400 that really leaves the household takes the cap to 1,520 by itself.
const assert = require('node:assert/strict');
const F = require('../../public/forecast');
const { read } = require('./second-earner-pay-by-payer');

const PERIOD = '2026-10-09', DAY = 7;
let nextId = 952000;
const row = (key, amount, when, label = 'Transfer', payee = 'Invented bank transfer') => ({ id: ++nextId, key, cents: amount * 100, label, payee, when, sync: when });
const outside = (when, amount = 400) => row('bills', -amount, when, 'Transfer', 'Invented outside bank');
const TO = 'QX731 TFR-TO', FROM = 'QX731 TFR-FR';
const facts = reading => ({ cap: reading.recommendation.weekly, permission: reading.recommendation.paydayAllocation.spendPermission,
  movable: reading.recommendation.paydayAllocation.movable, surplus: reading.period(PERIOD).surplus });
const held = (cap, permission = cap) => ({ cap, permission, movable: null, surplus: 2932.06 });

async function proveUnknownCreditBesideEqualRows() {
  assert.deepEqual(facts(await read(DAY, [])), { cap: 1530, permission: 1530, movable: 128.90, surplus: 2932.06 }, 'nothing');
  const alone = async (rows, why) => assert.deepEqual([facts(await read(DAY, rows)).cap], [1520], why + ', by itself');
  const check = async (rows, expected, why, day = DAY) => {
    const reading = await read(day, rows);
    assert.equal(reading.plan, 'live', why);
    assert.deepEqual(facts(reading), expected, why);
    assert.match(reading.html, /data-source="stackSummary\.surplus\.amount">\+\$2,932\.06/, why + ': the page shows its figures');
  };
  // In and out of Bills: the same day, one day later ((1,530 + 5) x 6 / 7 = 1,315.71), three days later (1,545 x 4 / 7 = 882.86), or out first.
  for (const [label, payee] of [['Transfer'], ['Uncategorised'], ['Transfer', 'SEND E-TFR ***Q7x']]) {
    await check([outside(DAY), row('bills', 400, DAY, label, payee)], held(1530), 'in and out, ' + label + ' ' + payee);
  }
  await check([outside(DAY), row('bills', 400, DAY + 1)], held(1530 + 5, 1315.71), 'out a day later', DAY + 1);
  await check([outside(DAY), row('bills', 400, DAY + 3)], held(1545, 882.86), 'out three days later', DAY + 3);
  await check([row('bills', 400, DAY - 2), outside(DAY)], held(1530), 'out two days before');
  await check([outside(DAY - 1), outside(DAY), row('bills', 400, DAY)], held(1530), 'two in, one out: one is ignored, one is spent');
  // Really spent: the cap falls as that spending does by itself.
  await alone([row('bills', 400, DAY, 'Household', 'Invented shop')], 'spending');
  await check([outside(DAY), row('bills', 400, DAY, 'Household', 'Invented shop')], held(1520), 'filed as spending');

  // Out to the household's own account: the 400 is still here and still unknown. The other account's equal credit is no proof.
  for (const [to, from] of [[undefined, undefined], [TO, FROM]]) {
    await check([outside(DAY), row('bills', 400, DAY, 'Transfer', to), row('weekly', -400, DAY, 'Transfer', from)], held(1530), 'moved on to an own account, ' + to);
  }
  // A real own top-up beside it keeps its own meaning, and the outside 400 stays unknown.
  await check([outside(DAY), row('weekly', 400, DAY, 'Transfer', TO), row('bills', -400, DAY, 'Transfer', FROM)], held(1530), 'beside an own top-up');
  // An unrelated 400 out of the other account: the outside money does not hide that fall.
  for (const label of ['Uncategorised', 'Transfer', 'Household']) {
    await alone([row('weekly', 400, DAY, label, 'Invented shop')], 'weekly account, ' + label);
    await check([outside(DAY), row('weekly', 400, DAY, label, 'Invented shop')], held(1520), 'beside an unrelated 400 out of the weekly account, ' + label);
  }
  const card = facts(await read(DAY, [outside(DAY), row('card', 400, DAY, 'Household', 'Invented shop')]));
  assert.deepEqual([card.cap, card.movable], [1520, null], 'beside a card purchase of 400');

  // An unknown credit of Oct 14 read in the next pay period, Oct 25 and 29, without the goal that falls due on Oct 21.
  const noGoal = w => { w.commitments = w.commitments.filter(item => item.id !== 'kite'); w.links = w.links.filter(link => link.goalRef.id !== 'kite'); };
  // The three minimums of Oct 18 (34.37 + 80.90 + 11.03) were never paid and are held here (OD-055, #2719). Less what was bought on the two
  // cards, 117.84: the cap is 1,575 on Oct 25 instead of 1,580, as with a bill of 117.84 on that day, and stays 1,595 on Oct 29.
  for (const [day, cap] of [[16, 1575], [20, 1595]]) {
    const before = facts(await read(day, [], 15, noGoal));
    assert.equal(before.cap, cap, 'hand value on day ' + day);
    for (const credit of [outside(5), outside(5, 1300), row('bills', -1337, 5, 'Payroll', 'Invented stranger')]) {
      assert.deepEqual(facts(await read(day, [credit], 15, noGoal)), { ...before, movable: null }, 'last pay period, read on day ' + day);
    }
  }

  // The extra payment named beside the first card is the same amount to move: 128.90 without a credit, blank with one.
  const advice = async rows => {
    const { data, recommendation } = await read(DAY, rows);
    data.plan.nextDollar = { policy: 'true-surplus-highest-interest', provenance: 'owner-stated' };
    data.debts.forEach((debt, i) => { debt.rate = 20 - i; });
    return F.recommend(data.plan, data.meta.asOf, { ...recommendation.planOptions, debts: data.debts }).defaultView.firstCard;
  };
  const plain = await advice([]), blank = await advice([outside(DAY)]);
  assert.deepEqual([plain.extraThisPayday, blank.extraThisPayday, blank.id], [128.90, null, plain.id], 'the extra payment beside the first card');
}

module.exports = { proveUnknownCreditBesideEqualRows };
