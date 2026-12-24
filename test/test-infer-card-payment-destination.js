'use strict';
/* Atlas infers a Bills payment's destination card when it carries no `card payment:` note (owner, Dale, #821 7174658128,
 * amending rule 17 for this case). The paying side's one reader (periodPayerPayments) now names the line for an un-noted
 * debit when exactly one line fits:
 *   1. Two-sided: a row of the opposite amount on exactly one card or HELOC account within ±3 days. Posted landing:
 *      calculated; pending landing: estimated. One to one; a note-tied payment's landing is reserved for it first.
 *   2. Expected amount: otherwise, within the larger of $1 and 1% of a minimum the plan schedules for exactly one line in
 *      the period: estimated.
 *   3. Ambiguity (two lines, two debits for one landing, two debits for one line's minimum) attributes nothing.
 *   4. A note always wins; internal household movements stay excluded; a line the debit's own row names is the only line
 *      inference may confirm; only a payment or transfer receipt (never a refund) is a landing.
 * The Credit line's Paid back, its minimum check and (through the same reading) the HELOC settlement all follow.
 * Invented data only: the #1641 fixture world (test/fixtures/card-posted-period-movement-data.js), as of 2026-08-20, a
 * HELOC minimum of 210 and a Travel card minimum of 20, both due 2026-08-22. Expectations are written by hand. */
const { readForecastSource } = require('./lib/engine-source');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const Forecast = require('../public/forecast');
const { fixture } = require('./fixtures/card-posted-period-movement-data');
const { loadStackPage } = require('./lib/budget-page-harness');

// Paid back prints a dash (null), not a zero, on a card that holds an unidentified posted credit (a landing no counted payment explains) beside
// debits that do not count: zero only when verified (Amendment 3.1-1; TL D21 (d): the dash is accepted; 3.3 item 2: a credit of unknown purpose
// is ignored until identified, so it can prove nothing). A card with no such credit still reads a verified 0.
const FIRST = '2026-08-18';
const THIRD = '2026-08-20';
// The card-payment shape of a TD transfer: "<ref> TFR-TO C/C" (Forecast's TD_CARD_RECIPIENT_RE). A transfer to a numbered account is not
// marked as a card payment by anything in the row, and Atlas infers no destination (3.1-3), so the
// un-noted card payments this file is about carry the card-payment descriptor.
const debit = (amount, extra = {}) => ({ id: 'to-' + (extra.id || 'line'), date: FIRST, atlasAccountId: 'chequing-a', accountRole: 'household-cash',
  categoryLabel: 'Payment, Transfer', amount, currency: 'cad', pending: false,
  original_name: 'EF789 TFR-TO C/C', displayedPayee: 'EF789 TFR-TO C/C', ...extra });
const landing = (account, amount, extra = {}) => ({ id: 'land-' + account + '-' + (extra.id || amount), date: FIRST, atlasAccountId: account,
  accountRole: account === 'heloc' ? 'heloc' : 'revolving-credit', categoryLabel: 'Payment, Transfer', amount: -amount,
  currency: 'cad', pending: false, original_name: 'PAYMENT RECEIVED', displayedPayee: 'Payment received', ...extra });

function world(rows, edit) {
  const { plan, debts, overlay, packet } = fixture();
  debts.push({ id: 'heloc', label: 'Example HELOC', structure: 'Interest-only revolving — never amortises', secured: true,
    balance: 42025.35, evidenceDate: THIRD, limit: 60000, pending: 0, rate: 4.9 });
  const travel = plan.obligations.find(o => o.debtId === 'travelvisa');
  travel.amount = 20;
  plan.obligations.push({ ...JSON.parse(JSON.stringify(travel)), id: 'heloc-minimum', debtId: 'heloc', name: 'HELOC minimum', amount: 210 });
  plan.cardPurchaseCoverage.opening.asOf = '2026-08-13';
  packet.syncEvidence.push({ id: 'chequing-a', role: 'household-cash', syncEvidence: 'proven', fields: { last_fetch: true } });
  packet.syncEvidence.push({ id: 'heloc', role: 'heloc', syncEvidence: 'proven', fields: { last_fetch: true } });
  packet.observationAsOf = THIRD;
  packet.coverageThrough = THIRD;
  packet.transactionWindow.endDate = THIRD;
  packet.transactions = rows.map(raw => {
    const { notes, original_name, ...row } = raw;
    return { ...row, ...Forecast.classifyCurrentPeriodTransaction.derivedFlags(raw, plan),
      ...(original_name ? { originalDescriptionKnown: true } : {}),
      coverageRef: 'invented-' + row.id, savingsPostingEvidence: row.pending ? 'pending' : 'posted' };
  });
  overlay.overlays = overlay.overlays.map(item => ({ ...item, evidenceDate: THIRD }));
  overlay.overlays.push({ locator: 'debts:heloc', field: 'balance', proposedValue: 42025.35, evidenceDate: THIRD });
  if (edit) edit(plan);
  return { meta: { asOf: THIRD }, accounts: [], revolvingExtra: [], plan, debts,
    liveOverlay: { ...overlay, operatingPlan: 'live', currentPeriodActuals: packet } };
}

async function read(rows, Engine, edit) {
  const page = await loadStackPage({ data: world(rows, edit), ...(Engine ? { Forecast: Engine } : {}) });
  assert.equal(page.status(), 'rendered');
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  const credit = view.stackSummary.credit;
  const line = id => credit.lines.find(l => l.id === id);
  return { credit, heloc: line('heloc'), travel: line('travelvisa'), unassigned: JSON.stringify(credit.unconfirmedPayments.map(p => p.amount)) };
}

test('1. two-sided: an un-noted debit with one HELOC landing counts toward the HELOC', async () => {
  const posted = await read([debit(300), landing('heloc', 300)]);
  assert.equal(posted.heloc.paidBack.amount, 300, 'posted landing: counted');
  assert.equal(posted.heloc.paidBack.trust, 'calculated', 'posted landing: calculated');
  assert.equal(posted.heloc.minimumCovered.value, true, 'and it covers the 210 minimum');
  assert.equal(posted.unassigned, '[]', 'nothing left unassigned');
  // A PENDING landing is no real posted payment (TL D21/FL-C2: only the card's POSTED payment counts; Amendment 3.1-3: no
  // destination is inferred from amount or date alone): the debit stays unassigned and nothing is counted, estimated.
  const pending = await read([debit(300), landing('heloc', 300, { pending: true })]);
  assert.equal(pending.heloc.paidBack.amount, 0, 'pending landing: not counted');
  assert.equal(pending.heloc.paidBack.trust, 'estimated', 'pending landing: estimated');
  assert.ok(!pending.heloc.paidBack.reasons.includes('card-payment-inferred-pending-landing'));
  assert.equal(pending.unassigned, '[300]', 'pending landing: the debit stays unassigned');
  const card = await read([debit(75), landing('travelvisa', 75)]);
  assert.equal(card.travel.paidBack.amount, 75, 'a spend card the same way');
});

test('1b. the window is ±3 days: day 3 counts, day 4 does not', async () => {
  const three = await read([debit(300), landing('heloc', 300, { date: '2026-08-15' })]);
  assert.equal(three.heloc.paidBack.amount, 300, '3 days before: counted');
  const four = await read([debit(300), landing('heloc', 300, { date: '2026-08-14' })]);
  assert.equal(four.heloc.paidBack.amount, 0, '4 days before: not counted');
  assert.equal(four.unassigned, '[300]');
});

test('2. expected amount: no landing, even equal to exactly one line\'s minimum, counts for nothing (route retired)', async () => {
  // The amount-only route is retired: No destination is inferred from amount or date alone (3.1-3; 3.3 item 4
  // :77 no minimum marked paid from unidentified evidence; TL D5: L15 stands over OD-044). Every un-noted card payment with no posted landing
  // is unassigned, counted against Surplus once, pays no minimum and names no card, whatever its size. The positive control is test 4 (a note).
  const heloc = await read([debit(210)]);
  assert.equal(heloc.heloc.paidBack.amount, 0, 'the HELOC minimum 210 is not matched by amount');
  assert.equal(heloc.heloc.paidBack.trust, 'estimated');
  assert.ok(!heloc.heloc.paidBack.reasons.includes('card-payment-inferred-by-minimum'));
  assert.equal(heloc.heloc.minimumCovered.value, false);
  assert.equal(heloc.unassigned, '[210]');
  const edge = await read([debit(212.1)]);
  assert.equal(edge.heloc.paidBack.amount, 0, '212.10 is within 1% of 210 and still not matched by amount');
  assert.equal(edge.unassigned, '[212.1]');
  const past = await read([debit(212.11)]);
  assert.equal(past.heloc.paidBack.amount, 0, '212.11 does not');
  assert.equal(past.unassigned, '[212.11]');
  const travel = await read([debit(21)]);
  assert.equal(travel.travel.paidBack.amount, 0, 'the Travel minimum 20: 21 is not matched by amount');
  assert.equal(travel.unassigned, '[21]');
  const travelPast = await read([debit(21.01)]);
  assert.equal(travelPast.travel.paidBack.amount, 0, '21.01 does not');
});

test('OD-044 infers only a Bills debit with a posted landing and keeps other unnoted transfers unassigned (#1869)', async () => {
  const weekly = { atlasAccountId: 'chequing-b' };
  // Paid back is a dash (null) where an unidentified posted credit sits on the card beside a debit that does not count: zero only when
  // verified (3.1-1; TL D21 (d) the dash is accepted). With no landing it is a verified 0.
  for (const [amount, receipts] of [[20, []], [75, [landing('travelvisa', 75)]]]) {
    const other = await read([debit(amount, weekly), ...receipts]);
    assert.deepEqual([other.travel.paidBack.amount, other.travel.minimumCovered.value, other.unassigned],
      [receipts.length ? null : 0, false, JSON.stringify([amount])], 'the Weekly debit has no ledger destination');
    const bills = await read([debit(amount), ...receipts]);
    assert.deepEqual([bills.travel.paidBack.amount, bills.travel.minimumCovered.value, bills.unassigned],
      receipts.length ? [amount, true, '[]'] : [0, false, JSON.stringify([amount])],
      receipts.length ? 'the otherwise identical Bills debit pays the one card with the posted landing (TL D21/FL-C2)'
        : 'a Bills debit with no posted landing is not matched to the minimum by amount');
  }

  const noted = await read([debit(75, { ...weekly, notes: 'card payment: HELOC' }), landing('travelvisa', 75)]);
  assert.deepEqual([noted.heloc.paidBack.amount, noted.travel.paidBack.amount, noted.unassigned],
    [75, null, '[]'], 'the Weekly payment follows its ledger note despite the matching receipt on another card (that card: an unidentified credit, a dash)');
});

test('2b. the expected minimum is the carried one (future minimums carry the latest statement, #821 7173859561)', async () => {
  // Travel's July statement says 35; the August 22 occurrence (no statement of its own) carries 35, estimated.
  const carried = plan => { plan.obligations.find(o => o.debtId === 'travelvisa').statementOccurrences =
    [{ scheduledDate: '2026-07-22', dueDate: '2026-07-22', minimum: 35, currency: 'cad', confidence: 'confirmed' }]; };
  // The amount-only route is retired (3.1-3; TL D5), so an un-noted 35 pays nothing; what the carry still decides is the
  // minimum the line publishes (35, not the plan's 20), which is what the mutant below removes.
  const at = await read([debit(35)], undefined, carried);
  assert.equal(at.travel.minimum.amount, 35, 'the line carries the latest statement minimum');
  assert.equal(at.travel.paidBack.amount, 0, 'an un-noted 35 is not matched to the carried minimum by amount');
  assert.ok(!at.travel.paidBack.reasons.includes('card-payment-inferred-by-minimum'));
  assert.equal(at.unassigned, '[35]');
  const plan = await read([debit(20)], undefined, carried);
  assert.equal(plan.travel.paidBack.amount, 0, 'the old plan amount 20 does not match either');
  assert.equal(plan.unassigned, '[20]');
  // Mutant: the carry removed from the one occurrence reader; the 35 no longer matches, which the first check rejects.
  const FILE = path.join(__dirname, '..', 'public', 'forecast.js');
  const source = readForecastSource(FILE);
  const anchor = '      if (prior && !statement) {\n';
  assert.equal(source.split(anchor).length, 2, 'carry mutant anchor found exactly once');
  const mod = new Module(FILE, module);
  mod.filename = FILE;
  mod.paths = Module._nodeModulePaths(path.dirname(FILE));
  mod._compile(source.replace(anchor, '      if (false) {\n'), FILE.replace(/\.js$/, '-no-carry.js'));
  const mutant = await read([debit(35)], mod.exports, carried);
  assert.equal(mutant.travel.minimum.amount, 20, 'MUTANT (no carry): the line shows the plan minimum 20, not the carried 35');
});

test('3. ambiguity attributes nothing', async () => {
  // Paid back is a dash (null), not a zero, on a line that holds an unidentified posted credit beside a debit that does not count (3.1-1; TL D21 (d)).
  const twoLines = await read([debit(80), landing('heloc', 80), landing('travelvisa', 80)]);
  assert.equal(twoLines.heloc.paidBack.amount, 0, 'two lines with a landing: neither');
  assert.equal(twoLines.travel.paidBack.amount, null);
  assert.equal(twoLines.unassigned, '[80]');
  const twoDebits = await read([debit(300, { id: 'a' }), debit(300, { id: 'b' }), landing('heloc', 300)]);
  assert.equal(twoDebits.heloc.paidBack.amount, 0, 'two debits for one landing: neither');
  assert.equal(twoDebits.unassigned, '[300,300]');
  const twoForMinimum = await read([debit(210, { id: 'a' }), debit(210, { id: 'b' })]);
  assert.equal(twoForMinimum.heloc.paidBack.amount, 0, 'two debits for one line\'s minimum: neither');
});

test('3b. a debit that fits two minimums still competes for each (#1831, OD-044)', async () => {
  // Invented minimums 100.00 (Travel) and 101.50 (HELOC). Tolerance: the larger of $1 and 1%, so Travel takes
  // 99.00-101.00 and the HELOC 100.48-102.52 (hand-derived). 100.75 fits both; 99.25 and 100.25 fit only Travel.
  const close = plan => {
    plan.obligations.find(o => o.debtId === 'travelvisa').amount = 100;
    plan.obligations.find(o => o.id === 'heloc-minimum').amount = 101.5;
  };
  const overlap = await read([debit(100.75, { id: 'a' }), debit(99.25, { id: 'b' })], null, close);
  assert.equal(overlap.travel.paidBack.amount, 0, '#1831: 99.25 competes with 100.75 for the Travel minimum: neither counts');
  assert.equal(overlap.heloc.paidBack.amount, 0, '100.75 fits both minimums: it counts toward neither');
  assert.equal(overlap.unassigned, '[100.75,99.25]', 'both debits stay unassigned');
  const bothFirst = await read([debit(99.25, { id: 'a' }), debit(100.25, { id: 'b' })], null, close);
  assert.equal(bothFirst.travel.paidBack.amount, 0, 'control: two debits that fit only Travel: neither');
  assert.equal(bothFirst.unassigned, '[99.25,100.25]');
  const alone = await read([debit(99.25)], null, close);
  // The amount-only route is retired (3.1-3; TL D5): a fit to one minimum, however exact, proves no destination.
  assert.equal(alone.travel.paidBack.amount, 0, 'control: 99.25 alone fits only Travel by amount: still not counted');
  assert.ok(!alone.travel.paidBack.reasons.includes('card-payment-inferred-by-minimum'));
  assert.equal(alone.unassigned, '[99.25]');
  const bothLines = await read([debit(100.75)], null, close);
  assert.deepEqual([bothLines.travel.paidBack.amount, bothLines.heloc.paidBack.amount], [0, 0],
    'control: 100.75 alone fits both minimums: neither');
});

test('3c. different payment dates cannot distinguish generic equal receipts on one card (#1703)', async () => {
  const first = debit(75, { id: 'first-debit' });
  const second = debit(75, { id: 'second-debit', date: THIRD });
  const firstReceipt = landing('travelvisa', 75, { id: 'first-receipt' });
  const secondReceipt = landing('travelvisa', 75, { id: 'second-receipt', date: THIRD });
  for (const rows of [[first, firstReceipt, second, secondReceipt], [secondReceipt, firstReceipt, second, first]]) {
    const result = await read(rows);
    assert.equal(result.travel.paidBack.amount, null, 'date and amount alone do not prove either debit');
    assert.equal(result.unassigned, '[75,75]');
  }

  const sameDay = await read([first, { ...second, date: FIRST }, firstReceipt, { ...secondReceipt, date: FIRST }]);
  assert.equal(sameDay.travel.paidBack.amount, null, 'separate row IDs alone cannot establish the two pairs');
  assert.equal(sameDay.unassigned, '[75,75]');

  const replay = await read([first, second, firstReceipt, { ...secondReceipt, id: firstReceipt.id }]);
  assert.equal(replay.travel.paidBack.amount, null, 'the same issuer row seen on two dates is not two receipts');
  assert.equal(replay.unassigned, '[75,75]');

  const shared = await read([first, second, { ...firstReceipt, date: '2026-08-19' }]);
  assert.equal(shared.travel.paidBack.amount, null, 'both compete for the only receipt');
  assert.equal(shared.unassigned, '[75,75]');

  const extraReceipt = await read([first, firstReceipt, secondReceipt]);
  assert.equal(extraReceipt.travel.paidBack.amount, null, 'the exact date alone cannot choose between two receipts for one debit');
  assert.equal(extraReceipt.unassigned, '[75]');

  const otherLine = await read([first, firstReceipt, second, landing('heloc', 75, { date: THIRD })]);
  assert.equal(otherLine.travel.paidBack.amount, null);
  assert.equal(otherLine.heloc.paidBack.amount, 0, 'equal amounts on different lines keep the OD-044 hold');
  assert.equal(otherLine.unassigned, '[75,75]');
});

test('3d. separate bank references distinguish same-day payments and preserve the surviving receipt', async () => {
  // Each debit also matches the scheduled minimum. When a pending receipt disappears,
  // that minimum cannot count its debit a second time alongside the surviving payment.
  const sent = (ref, extra = {}) => debit(20, { id: 'debit-' + ref, original_name: ref + ' TFR-TO C/C', ...extra });
  const received = (ref, extra = {}) => landing('travelvisa', 20, { id: 'receipt-' + ref,
    original_name: ref + ' TFR-FR INVENTED', displayedPayee: ref + ' TFR-FR INVENTED', ...extra });
  const first = sent('QA101'), second = sent('QB202');
  const posted = received('QA101'), pending = received('QB202', { pending: true });
  // Only the POSTED receipt backs its debit (TL D21/FL-C2); a pending receipt is no real posted payment, so its debit stays unassigned.
  const both = await read([pending, first, posted, second]);
  assert.equal(both.travel.paidBack.amount, 20);
  assert.equal(both.travel.paidBack.trust, 'estimated');
  assert.ok(!both.travel.paidBack.reasons.includes('card-payment-inferred-pending-landing'));
  assert.ok(both.travel.paidBack.reasons.includes('card-payment-destination-unconfirmed'));
  assert.equal(both.unassigned, '[20]');

  const dropped = await read([first, second, posted]);
  assert.equal(dropped.travel.paidBack.amount, 20);
  assert.equal(dropped.travel.paidBack.trust, 'estimated', 'the unassigned debit still makes the line incomplete');
  assert.ok(dropped.travel.paidBack.reasons.includes('card-payment-destination-unconfirmed'));
  assert.ok(!dropped.travel.paidBack.reasons.includes('card-payment-inferred-pending-landing'));
  assert.equal(dropped.unassigned, '[20]');

  const reused = await read([first, sent('QA101', { id: 'other-debit' }), posted]);
  assert.equal(reused.travel.paidBack.amount, null, 'two debits claim the same receipt and expected minimum');
  assert.equal(reused.unassigned, '[20,20]');

  // With no original bank text, the observer can still parse a reference from a display name.
  // Such a reference cannot distinguish otherwise identical same-day pairs on either leg.
  const displayOnly = row => ({ ...row, displayedPayee: row.original_name, original_name: null });
  const secondPosted = received('QB202');
  for (const rows of [
    [displayOnly(first), displayOnly(second), posted, secondPosted],
    [first, second, displayOnly(posted), displayOnly(secondPosted)],
    [first, second, posted, secondPosted].map(displayOnly),
  ]) {
    const unproved = await read(rows);
    assert.equal(unproved.travel.paidBack.amount, null, 'editable transfer references cannot qualify the pairing');
    assert.equal(unproved.unassigned, '[20,20]');
  }
});

test('3e. a receipt with a known source can only support a Bills debit from that source', async () => {
  const first = debit(75, { id: 'first-source', atlasAccountId: 'chequing-a' });
  const second = debit(75, { id: 'second-source', date: THIRD, atlasAccountId: 'chequing-a' });
  const forFirst = landing('travelvisa', 75, { id: 'receipt-for-first', tfrCounterpartyAccountId: 'chequing-a' });
  const forSecond = landing('travelvisa', 75, { id: 'receipt-for-second', date: THIRD, tfrCounterpartyAccountId: 'chequing-a' });
  const paired = await read([first, second, forSecond, forFirst]);
  assert.equal(paired.travel.paidBack.amount, 150);
  assert.equal(paired.unassigned, '[]');
  const forWeekly = { ...forFirst, tfrCounterpartyAccountId: 'chequing-b' };
  const conflict = await read([first, forWeekly]);
  assert.equal(conflict.travel.paidBack.amount, null, 'a matching amount and date cannot override conflicting source evidence');
  assert.equal(conflict.unassigned, '[75]');
  const weekly = await read([{ ...first, atlasAccountId: 'chequing-b' }, forWeekly]);
  assert.equal(weekly.travel.paidBack.amount, null, 'the receipt cannot expand unnoted inference beyond Bills (#1869)');
  assert.equal(weekly.unassigned, '[75]');
});

test('4. a note wins, and a note-tied payment keeps its landing', async () => {
  const noted = await read([debit(80, { notes: 'card payment: HELOC' }), landing('travelvisa', 80)]);
  assert.equal(noted.heloc.paidBack.amount, 80, 'the note names the HELOC: counted there');
  assert.equal(noted.travel.paidBack.amount, null, 'not on the card the landing suggests');
  const reserved = await read([debit(300, { id: 'n', notes: 'card payment: HELOC' }), debit(300, { id: 'u' }), landing('heloc', 300)]);
  assert.equal(reserved.heloc.paidBack.amount, 300, 'the noted payment counts once');
  assert.equal(reserved.unassigned, '[300]', 'the un-noted twin cannot reuse the noted payment\'s landing');
  const separate = await read([debit(300, { id: 'n', notes: 'card payment: HELOC' }), debit(300, { id: 'u' }),
    landing('heloc', 300), landing('travelvisa', 300)]);
  assert.equal(separate.heloc.paidBack.amount, 300);
  assert.equal(separate.travel.paidBack.amount, 300, 'the un-noted debit has one candidate after the noted receipt is reserved');
  assert.equal(separate.unassigned, '[]');
});

test('4b. an internal household transfer (a TFR-TO / TFR-FR pair between the chequing accounts, #1640) is never inferred', async () => {
  const out = debit(210, { id: 'tfr-out', original_name: 'EF901 TFR-TO 2223334', displayedPayee: 'EF901 TFR-TO 2223334' });
  const back = { ...debit(-210, { id: 'tfr-in', atlasAccountId: 'chequing-b', original_name: 'EF901 TFR-FR 1112223', displayedPayee: 'EF901 TFR-FR 1112223' }) };
  const r = await read([out, back]);
  assert.equal(r.heloc.paidBack.amount, 0, 'the 210 transfer matches the HELOC minimum but is an internal movement: not counted');
});

test('4c. a destination the row names is the only line inference may confirm (pre-review on #1650)', async () => {
  for (const field of ['cardPaymentDestination', 'minimumCategoryDebt']) {
    const other = await read([debit(75, { [field]: 'heloc' }), landing('travelvisa', 75)]);
    assert.equal(other.travel.paidBack.amount, null, field + ' names the HELOC: a Travel landing is not taken');
    assert.equal(other.heloc.paidBack.amount, 0, 'and no landing on the HELOC: nothing counted');
    assert.equal(other.unassigned, '[75]');
    const same = await read([debit(75, { [field]: 'heloc' }), landing('heloc', 75)]);
    assert.equal(same.heloc.paidBack.amount, 75, field + ' names the HELOC and the landing is there: confirmed');
    const byMinimum = await read([debit(20, { [field]: 'heloc' })]);
    assert.equal(byMinimum.travel.paidBack.amount, 0, field + ' names the HELOC: the Travel minimum (20) is not inferred');
  }
});

test('4d. only a payment or transfer receipt is a landing, never a purchase refund', async () => {
  const refund = await read([debit(75), landing('travelvisa', 75, { categoryLabel: 'Shopping', original_name: 'REFUND STORE', displayedPayee: 'Refund store' })]);
  assert.equal(refund.travel.paidBack.amount, null, 'a refund of the same amount is not a landing');
  assert.equal(refund.unassigned, '[75]');
});

test('4c2. two names that disagree infer nothing; a TD card payment credit is a landing', async () => {
  const conflict = await read([debit(75, { cardPaymentDestination: 'heloc', minimumCategoryDebt: 'travelvisa' }), landing('heloc', 75)]);
  assert.equal(conflict.heloc.paidBack.amount, 0, 'the row names two lines: nothing inferred');
  assert.equal(conflict.travel.paidBack.amount, null);
  const td = await read([debit(75), landing('travelvisa', 75, { categoryLabel: null, original_name: 'PAYMENT - THANK YOU', displayedPayee: 'PAYMENT - THANK YOU' })]);
  assert.equal(td.travel.paidBack.amount, 75, 'a TD "payment - thank you" credit (no category, the observer\'s flag) is a landing');
});

test('4e. a debit that competed for a reserved landing never falls through to the minimum rule (Codex on #1650)', async () => {
  const r = await read([debit(210, { id: 'n', notes: 'card payment: HELOC' }), debit(210, { id: 'u' }), landing('heloc', 210)]);
  assert.equal(r.heloc.paidBack.amount, 210, 'the noted 210 counts once; its twin is not added by the 210 minimum');
  assert.equal(r.unassigned, '[210]');
});

test('4e2. a minimum a noted payment already matches is taken: a second debit of that amount is not inferred to it', async () => {
  const r = await read([debit(210, { id: 'n', notes: 'card payment: HELOC' }), debit(210, { id: 'u' })]);
  assert.equal(r.heloc.paidBack.amount, 210, 'the noted 210 counts; the un-noted 210 does not claim the same minimum');
  assert.equal(r.unassigned, '[210]');
});

test('4f. a landing with contradictory evidence is no landing (Codex on #1650)', async () => {
  const aliases = await read([debit(300), landing('heloc', 300, { account: 'travelvisa' })]);
  assert.equal(aliases.heloc.paidBack.amount, 0, 'conflicting account aliases: not a landing');
  assert.equal(aliases.travel.paidBack.amount, null);
  const ambiguous = await read([debit(300), landing('heloc', 300, { pendingPostedAmbiguous: true })]);
  assert.equal(ambiguous.heloc.paidBack.amount, 0, 'an ambiguous pending/posted landing: not a landing');
});

test('5. the HELOC settlement follows: an inferred payment settles the HELOC minimum row too (#1646)', async () => {
  const page = await loadStackPage({ data: world([debit(300), landing('heloc', 300)]) });
  const rec = page.context().recommendation;
  const view = rec.payPeriodViews.find(v => v.start === page.selectedKey());
  const row = (view.bills || []).find(b => b.id === 'heloc-minimum');
  assert.ok(row, 'the HELOC minimum row is listed');
  assert.equal(row.status, 'PAID', 'settled on the bills side as on the Credit side');
});

test('6. mutants: landing reuse and the window edge are caught', async () => {
  const FILE = path.join(__dirname, '..', 'public', 'forecast-card-period.js');
  const source = fs.readFileSync(FILE, 'utf8');
  const compile = (from, to, name) => {
    assert.equal(source.split(from).length, 2, 'anchor found exactly once: ' + name);
    const mod = new Module(FILE, module);
    mod.filename = FILE;
    mod.paths = Module._nodeModulePaths(path.dirname(FILE));
    mod._compile(source.replace(from, to), FILE.replace(/\.js$/, '-' + name + '.js'));
    return mod.exports;
  };
  // Forecast loads the card module through require, so each mutant swaps the cached module for one run.
  const resolved = require.resolve('../public/forecast-card-period.js');
  const withModule = async (mutant, rows) => {
    const real = require.cache[resolved].exports, keep = { ...real };
    Object.assign(real, mutant);
    try { return await read(rows, Forecast); } finally { Object.assign(real, keep); }
  };
  const noReserve = compile('      if (own.length === 1) reserved.add(own[0]);\n', '', 'no-reserve');
  const r = await withModule(noReserve, [debit(300, { id: 'n', notes: 'card payment: HELOC' }), debit(300, { id: 'u' }), landing('heloc', 300)]);
  assert.equal(r.heloc.paidBack.amount, 600, 'MUTANT (no reservation): the landing is used twice and 600 is counted, which test 4 rejects');
  const wide = compile('  const INFER_WINDOW_DAYS = 3;', '  const INFER_WINDOW_DAYS = 4;', 'wide-window');
  const w = await withModule(wide, [debit(300), landing('heloc', 300, { date: '2026-08-14' })]);
  assert.equal(w.heloc.paidBack.amount, 300, 'MUTANT (±4 days): the day-4 landing counts, which test 1b rejects');
});

test('7. a posted receipt that already accounts for a minimum is never used again for that minimum (#1862)', async () => {
  // Travel's only minimum is 20. The 20.00 debit has its own posted 20.00 receipt; the 20.50 debit has none and also fits
  // the minimum's tolerance. By hand: the receipt accounts for 20.00, so 20.50 has no evidence left and stays unassigned.
  const receipted = [debit(20, { id: 'a' }), debit(20.5, { id: 'b' }), landing('travelvisa', 20)];
  const r = await read(receipted);
  assert.equal(r.travel.paidBack.amount, 20, 'only the receipt-backed 20.00 counts');
  assert.equal(r.unassigned, '[20.5]', 'the 20.50 stays on the list that needs a destination');
  // The same rows with the first debit noted: the note already took the minimum (control, unchanged).
  const noted = await read([debit(20, { id: 'a', notes: 'card payment: Travel Visa' }), debit(20.5, { id: 'b' }), landing('travelvisa', 20)]);
  assert.equal(noted.travel.paidBack.amount, 20);
  assert.equal(noted.unassigned, '[20.5]');
  // The 20.50 debit alone fits the minimum's tolerance but the amount-only route is retired (3.1-3; TL D5): it counts for nothing.
  const alone = await read([debit(20.5, { id: 'b' })]);
  assert.equal(alone.travel.paidBack.amount, 0);
  assert.equal(alone.travel.paidBack.trust, 'estimated');
  assert.ok(!alone.travel.paidBack.reasons.includes('card-payment-inferred-by-minimum'));
  assert.equal(alone.unassigned, '[20.5]');
  // The receipt may arrive pending: a pending receipt is no real posted payment (TL D21/FL-C2), so neither debit counts.
  const pending = await read([debit(20, { id: 'a' }), debit(20.5, { id: 'b' }), landing('travelvisa', 20, { pending: true })]);
  assert.equal(pending.travel.paidBack.amount, null, 'a dash: an unidentified credit sits on the card');
  assert.equal(pending.unassigned, '[20,20.5]');
  // An independent payment with its own receipt still counts beside it (a different amount, own receipt).
  const extra = await read([debit(20, { id: 'a' }), debit(75, { id: 'c' }), landing('travelvisa', 20), landing('travelvisa', 75)]);
  assert.equal(extra.travel.paidBack.amount, 95, 'each receipt counts exactly once');
  assert.equal(extra.unassigned, '[]');
  // Order does not matter: the unnoted debit listed first.
  const reversed = await read([debit(20.5, { id: 'b' }), debit(20, { id: 'a' }), landing('travelvisa', 20)]);
  assert.equal(reversed.travel.paidBack.amount, 20);
  assert.equal(reversed.unassigned, '[20.5]');
  // Overpayment (#1862, review): a receipted 25 already covers the 20 minimum, so an unnoted 20.50 stays unassigned.
  const over = await read([debit(25, { id: 'a' }), debit(20.5, { id: 'b' }), landing('travelvisa', 25)]);
  assert.equal(over.travel.paidBack.amount, 25, 'only the receipted 25 counts');
  assert.equal(over.unassigned, '[20.5]');
  // With its own receipt the 20.50 is a distinct payment and counts too.
  const overOwn = await read([debit(25, { id: 'a' }), debit(20.5, { id: 'b' }), landing('travelvisa', 25), landing('travelvisa', 20.5)]);
  assert.equal(overOwn.travel.paidBack.amount, 45.5);
  assert.equal(overOwn.unassigned, '[]');
  // Cumulative (#1862, review): receipted 11 and 9 together cover the 20 minimum.
  const parts = await read([debit(11, { id: 'a' }), debit(9, { id: 'c' }), debit(20.5, { id: 'b' }), landing('travelvisa', 11), landing('travelvisa', 9)]);
  assert.equal(parts.travel.paidBack.amount, 20, 'the two receipted payments count once each');
  assert.equal(parts.unassigned, '[20.5]');
  // Part of a minimum is not all of it: a receipted 9 leaves the minimum open, but a lone unnoted 20 no longer counts by amount.
  const partial = await read([debit(9, { id: 'a' }), debit(20, { id: 'b' }), landing('travelvisa', 9)]);
  assert.equal(partial.travel.paidBack.amount, 9);
  assert.equal(partial.unassigned, '[20]');
  // Noted and receipted evidence are summed (#1862, review round 2): a noted 11 and a receipted 9 cover the 20 minimum.
  const mixed = await read([debit(11, { id: 'a', notes: 'card payment: Travel Visa' }), debit(9, { id: 'c' }), debit(20.5, { id: 'b' }), landing('travelvisa', 9)]);
  assert.equal(mixed.travel.paidBack.amount, 20);
  assert.equal(mixed.unassigned, '[20.5]');
  // A debit with both a note and a receipt, above the minimum.
  const both = await read([debit(25, { id: 'a', notes: 'card payment: Travel Visa' }), debit(20.5, { id: 'b' }), landing('travelvisa', 25)]);
  assert.equal(both.travel.paidBack.amount, 25);
  assert.equal(both.unassigned, '[20.5]');
  // Monotonicity: giving an already-attributed debit a note, a receipt or both never lets the unmatched 20.50 count.
  const kinds = [{ note: false, receipt: true }, { note: true, receipt: true }, { note: true, receipt: false }];
  for (const first of kinds) for (const second of kinds) {
    const mk = (amount, id, kind) => [debit(amount, { id, ...(kind.note ? { notes: 'card payment: Travel Visa' } : {}) }), ...(kind.receipt ? [landing('travelvisa', amount)] : [])];
    const r = await read([...mk(11, 'a', first), ...mk(9, 'c', second), debit(20.5, { id: 'b' })]);
    assert.equal(r.travel.paidBack.amount, 20, 'note/receipt mix ' + JSON.stringify([first, second]) + ': the 20.50 never counts');
    assert.equal(r.unassigned, '[20.5]');
  }
  // Another line's minimum is untouched: the receipt-backed Travel debit does not take the HELOC minimum, and the 210 debit, with no
  // receipt and no note, is not matched to the HELOC by amount.
  const other = await read([debit(20, { id: 'a' }), debit(210, { id: 'h' }), landing('travelvisa', 20)]);
  assert.equal(other.travel.paidBack.amount, 20);
  assert.equal(other.heloc.paidBack.amount, 0, 'the HELOC minimum is not met by an unnoted debit of its amount');
  assert.equal(other.unassigned, '[210]');
});

test('7b. the same on the HELOC: Credit and Bills each count the receipt-backed 210 once (#1862)', async () => {
  const page = await loadStackPage({ data: world([debit(210, { id: 'a' }), debit(210.5, { id: 'b' }), landing('heloc', 210)]) });
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === page.selectedKey());
  const heloc = view.stackSummary.credit.lines.find(l => l.id === 'heloc');
  assert.equal(heloc.paidBack.amount, 210, 'Credit: the receipt-backed 210 only');
  assert.equal(JSON.stringify(view.stackSummary.credit.unconfirmedPayments.map(p => p.amount)), '[210.5]');
  assert.equal((view.bills || []).find(b => b.id === 'heloc-minimum').status, 'PAID', 'Bills: the minimum is settled by that one payment');
});

test('8. mutants: a landing shared by two debits, and a pending landing, are caught (#1862, #2488)', async () => {
  // The expected-amount route these mutants once broke is retired (3.1-3; TL D5). The same protection lives in
  // two live lines of inferDestinations: one posted landing proves a debit only when no other debit competes for it, and a pending
  // landing proves nothing. Each mutant removes one line; the checks of tests 3 and 1 must reject it.
  const FILE = path.join(__dirname, '..', 'public', 'forecast-card-period.js');
  const source = fs.readFileSync(FILE, 'utf8');
  const resolved = require.resolve('../public/forecast-card-period.js');
  const run = async (from, to, name, rows) => {
    assert.equal(source.split(from).length, 2, 'anchor found exactly once: ' + name);
    const mod = new Module(FILE, module);
    mod.filename = FILE;
    mod.paths = Module._nodeModulePaths(path.dirname(FILE));
    mod._compile(source.replace(from, to), FILE.replace(/\.js$/, '-' + name + '.js'));
    const real = require.cache[resolved].exports, keep = { ...real };
    Object.assign(real, mod.exports);
    try { return await read(rows, Forecast); } finally { Object.assign(real, keep); }
  };
  const shared = await run('      if (landing.duplicate || unresolved.some(other => other !== debit && resolved.get(other).includes(landing))) continue;\n',
    '      if (landing.duplicate) continue;\n', 'shared-landing', [debit(300, { id: 'a' }), debit(300, { id: 'b' }), landing('heloc', 300)]);
  assert.equal(shared.heloc.paidBack.amount, 600, 'MUTANT (no competition): both debits take the one landing, which test 3 rejects');
  const pending = await run("      if (landing.pending || landing.tx.savingsPostingEvidence !== 'posted') continue;\n",
    '', 'pending-landing', [debit(300), landing('heloc', 300, { pending: true })]);
  assert.equal(pending.heloc.paidBack.amount, 300, 'MUTANT (pending counts): the pending landing proves the debit, which test 1 rejects');
});

test('9. a covered minimum is no evidence about where an ambiguous debit landed (#1831)', async () => {
  // Invented equal minimums of 20 on the Travel card and the HELOC. A separate noted 35 covers Travel (an overpayment).
  const equal = plan => { plan.obligations.find(o => o.id === 'heloc-minimum').amount = 20; };
  const noted = debit(35, { id: 'n', notes: 'card payment: Travel Visa' });
  const alone = await read([debit(20, { id: 'u' })], null, equal);
  assert.deepEqual([alone.travel.paidBack.amount, alone.heloc.paidBack.amount, alone.unassigned], [0, 0, '[20]'], 'control: an unnoted 20 fits both lines: nothing');
  const both = await read([noted, debit(20, { id: 'u' })], null, equal);
  assert.equal(both.travel.paidBack.amount, 35, 'the noted 35 counts toward Travel');
  assert.equal(both.heloc.paidBack.amount, 0, 'the unnoted 20 still fits two lines: it does not settle the HELOC alone');
  assert.equal(both.unassigned, '[20]');
  const receipt = await read([noted, debit(20, { id: 'u' }), landing('heloc', 20)], null, equal);
  assert.equal(receipt.heloc.paidBack.amount, 20, 'positive control: a HELOC receipt of 20 settles the HELOC');
  // Single candidate: a covered line still vetoes reuse (#1862), so a second debit of that amount is not inferred.
  const single = await read([noted, debit(20.5, { id: 'u' })], null);
  assert.equal(single.travel.paidBack.amount, 35, 'a covered minimum is not counted a second time');
  // Mutant: a debit whose own row names a line may take any landing (the naming veto removed). Test 4c rejects it.
  const FILE = path.join(__dirname, '..', 'public', 'forecast-card-period.js');
  const source = fs.readFileSync(FILE, 'utf8');
  const from = '    const allowed = (d, cardId) => !named.get(d) || named.get(d) === cardId;\n';
  assert.equal(source.split(from).length, 2, 'naming-veto anchor found exactly once');
  const mod = new Module(FILE, module);
  mod.filename = FILE;
  mod.paths = Module._nodeModulePaths(path.dirname(FILE));
  mod._compile(source.replace(from, '    const allowed = () => true;\n'), FILE.replace(/\.js$/, '-no-naming-veto.js'));
  const resolved = require.resolve('../public/forecast-card-period.js');
  const real = require.cache[resolved].exports, keep = { ...real };
  Object.assign(real, mod.exports);
  try {
    const m = await read([debit(75, { cardPaymentDestination: 'heloc' }), landing('travelvisa', 75)], Forecast);
    assert.equal(m.travel.paidBack.amount, 75, 'MUTANT: the HELOC-named debit takes the Travel landing');
  } finally { Object.assign(real, keep); }
});
