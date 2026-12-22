'use strict';
/* BACKLOG obs 4 (a) and (b) (#1298 review; lead ruling, ATLAS LEAD 11, 2026-11-19): the "card payment: <card>" note is
 * the bank-side identity (operating contract). Neither conflict resolves silently, and both resolve the cautious way.
 *   (a) A payment-like card credit never pairs with a debit whose note names a different card. The debit pays the
 *       card its note names (OD-040, OD-044: a ledger note wins); the credit stays without a source.
 *   (b) A debit whose payee identity names one manual card (payDown) while its note names another pays no card. It
 *       is held To confirm once by the held reader, with reason 'card-payment-destination-conflict'; its minimum stays
 *       to confirm; and the card drawer names the conflict where the held list does not list it (Savings).
 *
 * Path: invented raw Lunch Money rows (notes included) -> scripts/live-plan.js fromObservation -> the served packet
 * (the note's card stamped as cardPaymentNoteDestination, the raw note dropped) -> Forecast.recommend (card coverage,
 * the active period's held list and drawer, From-today funding, Balance After Deductions).
 *
 * Invented world (test/fixtures/card-coverage-aggregate-world.js): payday anchor 2026-09-18, as of 2026-09-20, Bills
 * 500, groceries 150, a 25 card minimum due on the as-of. By hand:
 *   (a) an 80 grocery purchase on the travel card; a 105 TD "TFR-TO C/C" Bills debit and an equal -105 payment-like
 *       credit on the travel card.
 *       - Paired (no note, or a note naming the travel card): the 105 covers the 25 minimum and the 80 purchase;
 *         available now = (500 - 105) - (150 - 80) = 325.
 *       - Noted for the cash back card: the 105 pays that card, on which nothing was bought, so all of it comes off
 *         once (Amendment 3.11). The travel card keeps its 80 purchase and its 25 minimum: available now
 *         = 395 - 80 - (150 - 80) - 25 = 220; Surplus = 1000 - 150 - 105 = 745 (the 80 is inside groceries and larger
 *         than the 25: one card, one hold, Amendment 3.8).
 *   (b) payDownOnly [mbna], an MBNA 25 minimum; a 60 Bills debit with the MBNA payee identity.
 *       - No note, or a note naming MBNA: pays the minimum 25 and 35 beyond; available = (500 - 60) - 150 = 290;
 *         Balance After Deductions = 1000 - 25 - 150 - 35 = 790.
 *       - Noted for a third card: pays no card. It comes off once as a payment with no known card, the minimum stays to
 *         confirm; Surplus = 1000 - 25 - 150 - 60 = 765, the cautious side of 790 (Amendment 3.3, 1 and 2). It gives
 *         no spending permission: available now and the predicted close are blank (Amendment 3.3, 4).
 *       - From Savings, noted for a third card: Bills untouched, the minimum stays held; Surplus = 1000 - 25 - 150 = 825
 *         (850 with the minimum paid). The drawer asks, naming the conflict; again no permission.
 *   (c) Every other path a conflicted debit can reach pays no card either (Codex P1 on #1407): a Lunch Money group
 *       (U5) and the TD note path. Hand values are in section (c).
 *
 * `node test/test-card-payment-note-conflicts.js`
 */
const assert = require('node:assert/strict');
const { world, run } = require('./fixtures/card-coverage-aggregate-world');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

function serve(rows, opts) {
  const s = run(world(rows, opts));
  const period = s.advice.defaultView.calendarPeriods[0];
  const drawer = period.cardPurchaseCoverage || {};
  const held = period.heldOutflowsToConfirm;
  const moved = (period.householdBudget.find(r => r.id === 'other-spending')?.recon || [])
    .filter(r => r.reclassifiedCashDebit === true);
  const unassigned = [...(held?.recon || []), ...moved];
  const credit = period.stackSummary.credit;
  return { s, coverage: s.coverage, available: s.period.fromTodayFunding.availableNow,
    surplus: period.stackSummary.surplus.amount, unnamed: credit.unassignedConfirmed.amount,
    onCard: Object.fromEntries(credit.lines.map(l => [l.id, l.deduction && l.deduction.amount])),
    afterDeductions: s.advice.defaultView.predictedEndingBalance,
    reconciled: (s.coverage.payments || []).filter(p => p.status === 'reconciled').length,
    minimum: (s.coverage.minimumCoverage || []).map(m => [m.covered, m.status]),
    issues: (s.coverage.issues || []).map(i => i.code),
    asked: (drawer.toConfirm || []).map(r => [r.amount, r.diagnostic || null]), listed: drawer.toConfirmListedUnderHeld || 0,
    held: unassigned.map(r => [r.amount, r.reason || r.includeReason || null]),
    debit: s.packet.transactions.find(t => t.amount === 105 || t.amount === 60) };
}

console.log('(a) a payment-like card credit and a debit noted for another card: the note wins, they never pair');
{
  const td = notes => ['bills', 105, null, 'cash', { payee: 'TFR-TO C/C', original_name: 'AB123 TFR-TO C/C',
    category_name: 'Credit Card Payment', ...(notes ? { notes } : {}) }];
  const credit = ['card', -105, null, 'credit', { payee: 'Invented card payment', category_name: 'Credit Card Payment' }];
  const purchase = ['card', 80, null, 'purchase'];
  const control = serve([purchase, td(null), credit]);
  ok(control.reconciled === 1 && control.available === 325 && JSON.stringify(control.minimum) === '[[25,"covered-by-payment"]]',
    'control (no note): they pair; the minimum and the purchase are covered; available 325', JSON.stringify([control.reconciled, control.available]));
  const same = serve([purchase, td('card payment: Travel Visa'), credit]);
  ok(same.reconciled === 1 && same.available === 325, 'a note naming the credit\'s own card still pairs; available 325');
  const other = serve([purchase, td('card payment: TD Cash Back Visa'), credit]);
  ok(other.debit.cardPaymentNoteDestination === 'cashback' && !Object.hasOwn(other.debit, 'notes'),
    'the packet carries only the note\'s card (cash back), never the note text');
  ok(other.coverage.status === 'ready' && other.coverage.payments.length === 1 && other.onCard.cashback === 105
    && other.onCard.travelvisa === 0 && JSON.stringify(other.coverage.toConfirm.map(r => [r.basis, r.amount]))
      === '[["card-payment-source-unconfirmed",105]]',
  'noted for the cash back card: one payment, on that card; the travel card\'s credit still needs its own source',
  JSON.stringify([other.onCard, other.coverage.toConfirm]));
  ok(other.available === 220 && other.surplus === 745 && other.coverage.reservedCash === 80
    && JSON.stringify(other.minimum) === '[[0,"to-confirm"]]',
  'the travel card keeps its 80 and its 25: available 395 - 80 - 70 - 25 = 220, Surplus 1000 - 150 - 105 = 745, never 325 / 825',
  JSON.stringify([other.available, other.surplus, other.coverage.reservedCash, other.minimum]));
  const otherReceipt = ['card2', -105, null, 'credit'];
  const mapped = serve([td('card payment: Travel Visa'), otherReceipt], { twoCards: true });
  assert.equal(mapped.coverage.status, 'ready', 'a proved payment survives the other card receipt');
  assert.deepEqual(mapped.minimum, [[25, 'covered-by-payment']], 'the posted note settles the named card');
  assert.deepEqual(mapped.coverage.toConfirm.map(row => [row.basis, row.amount]),
    [['card-payment-source-unconfirmed', 105]], 'the other card receipt still needs its own source');
  const mixed = serve([td('card payment: Travel Visa'), td('card payment: TD Cash Back Visa'), otherReceipt], { twoCards: true });
  // Two debits of 105, each naming its own card, nothing bought on either: 500 - 210 - 150 = 140 now, and
  // 1000 - 150 - 105 - 105 = 640 (the 25 minimum is inside the travel card's 105). The second card's credit has no source.
  assert.deepEqual([mixed.onCard.travelvisa, mixed.onCard.cashback, mixed.available, mixed.surplus], [105, 105, 140, 640],
    'each note pays its own card once (OD-044)');
  assert.deepEqual(mixed.coverage.toConfirm.map(row => [row.basis, row.amount]), [['card-payment-source-unconfirmed', 105]],
    'the second card\'s credit still needs its own source');
}

console.log('(b) a payee destination its note contradicts pays no card and comes off once, without permission');
{
  const policy = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: ['mbna'],
    opening: { asOf: '2026-09-18', confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } };
  const opts = { card: 'mbna', policy };
  const mbna = (account, notes) => [account, 60, null, 'cash', { payee: 'MBNA PAYMENT', category_name: 'Credit Card Payment',
    ...(notes ? { notes } : {}) }];
  for (const [why, notes] of [['no note', null], ['a note naming MBNA', 'card payment: MBNA']]) {
    const x = serve([mbna('bills', notes)], opts);
    ok(JSON.stringify(x.minimum) === '[[25,"covered-by-payment"]]' && x.available === 290 && x.afterDeductions === 790
      && x.held.length === 0 && x.asked.length === 0, why + ': pays the MBNA minimum and 35 beyond; 290 / 790; nothing To confirm',
    JSON.stringify([x.minimum, x.available, x.afterDeductions, x.held, x.asked]));
  }
  const conflict = serve([mbna('bills', 'card payment: Triangle Mastercard')], opts);
  ok(conflict.debit.cardPaymentDestination === 'mbna' && conflict.debit.cardPaymentNoteDestination === 'triangle',
    'the packet carries both cards: the payee\'s (MBNA) and the note\'s (Triangle)');
  ok(conflict.reconciled === 0 && JSON.stringify(conflict.minimum) === '[[0,"to-confirm"]]',
    'neither wins: it pays no card and the MBNA minimum stays to confirm');
  ok(conflict.unnamed === 60 && conflict.held.length === 0
    && JSON.stringify(conflict.asked) === '[[60,"card-payment-destination-conflict"]]' && conflict.listed === 0,
    'counted once, as a payment with no known card and not also in Budget; the drawer asks about the card conflict',
    JSON.stringify([conflict.unnamed, conflict.held, conflict.asked, conflict.listed]));
  ok(conflict.surplus === 765 && conflict.available === null && conflict.afterDeductions === null,
    'Surplus 1000 - 25 - 150 - 60 = 765 (the cautious side of 790); no permission: available now and the close are blank',
    JSON.stringify([conflict.surplus, conflict.available, conflict.afterDeductions]));
  const savings = serve([mbna('savings', 'card payment: Triangle Mastercard')], { ...opts, savingsOpening: 500 });
  ok(savings.held.length === 0 && JSON.stringify(savings.asked) === '[[60,"card-payment-destination-conflict"]]',
    'from Savings: not held, so the drawer asks and names the conflict', JSON.stringify([savings.held, savings.asked]));
  ok(savings.surplus === 825 && savings.available === null && JSON.stringify(savings.minimum) === '[[0,"to-confirm"]]',
    'from Savings: the minimum stays held; Surplus 1000 - 25 - 150 = 825 (850 with the minimum paid); no permission',
    JSON.stringify([savings.surplus, savings.available, savings.minimum]));
  const question = (savings.s.advice.defaultView.calendarPeriods[0].cardPurchaseCoverage.toConfirm || [])[0];
  ok(question && question.question === 'To confirm: which card did this pay? Its payee, category and note don\'t agree on one card.',
    'the question says why, in one line that covers the payee, the category and the note', question && question.question);
}

console.log('(c) a group refuses a payee/note conflict; a bank transfer that names no card follows its note');
{
  // Invented: two cards (travel and an MBNA payDown card), the travel card's 25 minimum, an 80 travel purchase, and
  // a 105 Bills debit. By hand: Bills (500 - 105) = 395; groceries left 150 - 80 = 70.
  //   - paid: available = 395 - 70 = 325; Balance After Deductions = 1000 - 25 - 150 = 825.
  //   - a conflict debit comes off once: Surplus = 1000 - 150 - 105 = 745. The 25 minimum is inside the card's 80
  //     purchase, which groceries already holds (one card, one hold: Amendment 3.8). No permission (Amendment 3.3, 4).
  const opts = { twoCards: true, payDownOnly: ['mbna'] };
  const group = { group_parent_id: 777001 };
  const purchase = ['card', 80, null, 'purchase'];
  const credit = ['card', -105, null, 'credit', { payee: 'Invented card payment', category_name: 'Credit Card Payment', ...group }];
  const debit = (payee, extra) => ['bills', 105, null, 'cash', { payee, category_name: 'Credit Card Payment',
    notes: 'card payment: Travel Visa', ...extra }];
  const read = x => ({ status: x.coverage.status, paid: x.reconciled, available: x.available, afterDeductions: x.afterDeductions,
    held: x.held, minimum: x.minimum, surplus: x.surplus, unnamed: x.unnamed });
  // U5 group: Codex's world. A grouped MBNA-payee debit noted for the travel card beside a grouped travel credit.
  const grouped = read(serve([purchase, debit('MBNA PAYMENT', group), credit], opts));
  ok(grouped.status === 'unavailable' && grouped.paid === 0 && grouped.available === null,
    'group: the conflict pays no card; the group withholds, so 325 is never published', JSON.stringify(grouped));
  ok(grouped.unnamed === 105 && grouped.held.length === 0 && grouped.surplus === 745 && grouped.afterDeductions === null
    && JSON.stringify(grouped.minimum) === '[[0,"to-confirm"]]',
  'group: counted once as money out (Surplus 745), not also in Budget; no permission; minimum to confirm', JSON.stringify(grouped));
  const groupedControl = read(serve([purchase, debit('Invented card payment', group), credit], opts));
  ok(groupedControl.paid === 1 && groupedControl.available === 325 && groupedControl.afterDeductions === 825
    && groupedControl.held.length === 0, 'group control (no payee identity): the group pays the travel card; 325 / 825');
  // Note path: the bank's own text is a transfer that names no card, the note names the travel card, no credit.
  // A ledger note wins (OD-044): the travel card is paid, 25 minimum and 80 purchase; 395 - 70 = 325; 1000 - 25 - 150 = 825.
  const td = read(serve([purchase, debit('MBNA PAYMENT', { original_name: 'AB123 TFR-TO C/C' })], opts));
  ok(td.paid === 1 && td.held.length === 0 && td.unnamed === 0 && td.available === 325 && td.surplus === 825
    && JSON.stringify(td.minimum) === '[[25,"covered-by-payment"]]',
  'note path: the note pays the travel card, once; available 325, Surplus 825', JSON.stringify(td));
  const tdControl = read(serve([purchase, debit('TFR-TO C/C', { original_name: 'AB123 TFR-TO C/C' })], opts));
  ok(tdControl.paid === 1 && tdControl.available === 325 && tdControl.afterDeductions === 825 && tdControl.held.length === 0,
    'TD note control (no payee identity): the note pays the travel card; 325 / 825');
}

console.log(`\nAll card payment note conflict checks passed (${checks}).`);
