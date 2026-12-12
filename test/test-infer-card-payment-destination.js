'use strict';
/* #2488: a ledger assignment or uniquely linked posted issuer receipt
 * can name the card. A pending landing, minimum fit or similar purchase
 * cannot turn the debit into a repayment. Ambiguity stays unassigned.
 * Only a qualifying payment or transfer receipt can establish a landing.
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

const FIRST = '2026-08-18';
const THIRD = '2026-08-20';
const debit = (amount, extra = {}) => ({ id: 'to-' + (extra.id || 'line'), date: FIRST, atlasAccountId: 'chequing-a', accountRole: 'household-cash',
  categoryLabel: 'Payment, Transfer', amount, currency: 'cad', pending: false,
  original_name: 'EF789 TFR-TO 7654321', displayedPayee: 'EF789 TFR-TO 7654321', ...extra });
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
  const pending = await read([debit(300), landing('heloc', 300, { pending: true })]);
  assert.equal(pending.heloc.paidBack.amount, 0, 'a pending landing cannot settle a minimum');
  assert.equal(pending.heloc.minimumCovered.value, false);
  assert.equal(pending.unassigned, '[300]');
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

test('2. a unique minimum, even exact, is not evidence of a card payment', async () => {
  for (const amount of [20, 21, 21.01, 210, 212.1, 212.11]) {
    const r = await read([debit(amount)]);
    assert.deepEqual([r.travel.paidBack.amount, r.heloc.paidBack.amount, r.unassigned],
      [0, 0, JSON.stringify([amount])]);
    assert.equal(r.travel.minimumCovered.value, false);
    assert.equal(r.heloc.minimumCovered.value, false);
  }
});

test('OD-044 infers only a Bills debit and keeps other unnoted transfers unassigned (#1869)', async () => {
  const weekly = { atlasAccountId: 'chequing-b' };
  for (const [amount, receipts] of [[20, []], [75, [landing('travelvisa', 75)]]]) {
    const other = await read([debit(amount, weekly), ...receipts]);
    assert.deepEqual([other.travel.paidBack.amount, other.travel.minimumCovered.value, other.unassigned],
      [0, false, JSON.stringify([amount])], 'the Weekly debit has no ledger destination');
    const bills = await read([debit(amount), ...receipts]);
    assert.deepEqual([bills.travel.paidBack.amount, bills.travel.minimumCovered.value, bills.unassigned],
      receipts.length ? [amount, true, '[]'] : [0, false, JSON.stringify([amount])],
      'only Bills with a qualified receipt counts');
  }

  const noted = await read([debit(75, { ...weekly, notes: 'card payment: HELOC' }), landing('travelvisa', 75)]);
  assert.deepEqual([noted.heloc.paidBack.amount, noted.travel.paidBack.amount, noted.unassigned],
    [75, 0, '[]'], 'the Weekly payment follows its ledger note despite the matching receipt on another card');
});

test('2b. the expected minimum is the carried one (future minimums carry the latest statement, #821 7173859561)', async () => {
  // Travel's July statement says 35; the August 22 occurrence (no statement of its own) carries 35, estimated.
  const carried = plan => { plan.obligations.find(o => o.debtId === 'travelvisa').statementOccurrences =
    [{ scheduledDate: '2026-07-22', dueDate: '2026-07-22', minimum: 35, currency: 'cad', confidence: 'confirmed' }]; };
  const at = await read([debit(35)], undefined, carried);
  assert.equal(at.travel.minimum.amount, 35, 'the carried amount is still planned');
  assert.equal(at.travel.paidBack.amount, 0);
  assert.equal(at.unassigned, '[35]');
  const plan = await read([debit(20)], undefined, carried);
  assert.equal(plan.travel.paidBack.amount, 0, 'the old plan amount 20 no longer matches');
  assert.equal(plan.unassigned, '[20]');
  // The statement still sets the plan, independently of any payment.
  const FILE = path.join(__dirname, '..', 'public', 'forecast.js');
  const source = readForecastSource(FILE);
  const anchor = '      if (prior && !statement) {\n';
  assert.equal(source.split(anchor).length, 2, 'carry mutant anchor found exactly once');
  const mod = new Module(FILE, module);
  mod.filename = FILE;
  mod.paths = Module._nodeModulePaths(path.dirname(FILE));
  mod._compile(source.replace(anchor, '      if (false) {\n'), FILE.replace(/\.js$/, '-no-carry.js'));
  const mutant = await read([debit(35)], mod.exports, carried);
  assert.notEqual(mutant.travel.minimum.amount, 35, 'MUTANT: the carried minimum disappeared');
});

test('3. ambiguity attributes nothing', async () => {
  const twoLines = await read([debit(80), landing('heloc', 80), landing('travelvisa', 80)]);
  assert.equal(twoLines.heloc.paidBack.amount, 0, 'two lines with a landing: neither');
  assert.equal(twoLines.travel.paidBack.amount, 0);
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
  assert.equal(alone.travel.paidBack.amount, 0, 'a unique amount is still insufficient');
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
    assert.equal(result.travel.paidBack.amount, 0, 'date and amount alone do not prove either debit');
    assert.equal(result.unassigned, '[75,75]');
  }

  const sameDay = await read([first, { ...second, date: FIRST }, firstReceipt, { ...secondReceipt, date: FIRST }]);
  assert.equal(sameDay.travel.paidBack.amount, 0, 'separate row IDs alone cannot establish the two pairs');
  assert.equal(sameDay.unassigned, '[75,75]');

  const replay = await read([first, second, firstReceipt, { ...secondReceipt, id: firstReceipt.id }]);
  assert.equal(replay.travel.paidBack.amount, 0, 'the same issuer row seen on two dates is not two receipts');
  assert.equal(replay.unassigned, '[75,75]');

  const shared = await read([first, second, { ...firstReceipt, date: '2026-08-19' }]);
  assert.equal(shared.travel.paidBack.amount, 0, 'both compete for the only receipt');
  assert.equal(shared.unassigned, '[75,75]');

  const extraReceipt = await read([first, firstReceipt, secondReceipt]);
  assert.equal(extraReceipt.travel.paidBack.amount, 0, 'the exact date alone cannot choose between two receipts for one debit');
  assert.equal(extraReceipt.unassigned, '[75]');

  const otherLine = await read([first, firstReceipt, second, landing('heloc', 75, { date: THIRD })]);
  assert.equal(otherLine.travel.paidBack.amount, 0);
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
  const both = await read([pending, first, posted, second]);
  assert.equal(both.travel.paidBack.amount, 20);
  assert.equal(both.travel.paidBack.trust, 'estimated');
  assert.equal(both.unassigned, '[20]');

  const dropped = await read([first, second, posted]);
  assert.equal(dropped.travel.paidBack.amount, 20);
  assert.equal(dropped.travel.paidBack.trust, 'estimated', 'the unassigned debit still makes the line incomplete');
  assert.ok(dropped.travel.paidBack.reasons.includes('card-payment-destination-unconfirmed'));
  assert.ok(!dropped.travel.paidBack.reasons.includes('card-payment-inferred-pending-landing'));
  assert.equal(dropped.unassigned, '[20]');

  const reused = await read([first, sent('QA101', { id: 'other-debit' }), posted]);
  assert.equal(reused.travel.paidBack.amount, 0, 'two debits claim the same receipt and expected minimum');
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
    assert.equal(unproved.travel.paidBack.amount, 0, 'editable transfer references cannot qualify the pairing');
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
  assert.equal(conflict.travel.paidBack.amount, 0, 'a matching amount and date cannot override conflicting source evidence');
  assert.equal(conflict.unassigned, '[75]');
  const weekly = await read([{ ...first, atlasAccountId: 'chequing-b' }, forWeekly]);
  assert.equal(weekly.travel.paidBack.amount, 0, 'the receipt cannot expand unnoted inference beyond Bills (#1869)');
  assert.equal(weekly.unassigned, '[75]');
});

test('4. a note wins, and a note-tied payment keeps its landing', async () => {
  const noted = await read([debit(80, { notes: 'card payment: HELOC' }), landing('travelvisa', 80)]);
  assert.equal(noted.heloc.paidBack.amount, 80, 'the note names the HELOC: counted there');
  assert.equal(noted.travel.paidBack.amount, 0, 'not on the card the landing suggests');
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
    assert.equal(other.travel.paidBack.amount, 0, field + ' names the HELOC: a Travel landing is not taken');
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
  assert.equal(refund.travel.paidBack.amount, 0, 'a refund of the same amount is not a landing');
  assert.equal(refund.unassigned, '[75]');
});

test('4c2. two names that disagree infer nothing; a TD card payment credit is a landing', async () => {
  const conflict = await read([debit(75, { cardPaymentDestination: 'heloc', minimumCategoryDebt: 'travelvisa' }), landing('heloc', 75)]);
  assert.equal(conflict.heloc.paidBack.amount, 0, 'the row names two lines: nothing inferred');
  assert.equal(conflict.travel.paidBack.amount, 0);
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
  assert.equal(aliases.travel.paidBack.amount, 0);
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
  const alone = await read([debit(20.5, { id: 'b' })]);
  assert.equal(alone.travel.paidBack.amount, 0);
  assert.equal(alone.unassigned, '[20.5]');
  const pending = await read([debit(20, { id: 'a' }), debit(20.5, { id: 'b' }), landing('travelvisa', 20, { pending: true })]);
  assert.equal(pending.travel.paidBack.amount, 0);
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
  // Partial receipt evidence cannot justify a second unassigned transfer.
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
  // Another line's minimum is untouched: the receipt-backed Travel debit does not take the HELOC minimum.
  const other = await read([debit(20, { id: 'a' }), debit(210, { id: 'h' }), landing('travelvisa', 20)]);
  assert.equal(other.travel.paidBack.amount, 20);
  assert.equal(other.heloc.paidBack.amount, 0, 'the HELOC has no qualifying evidence');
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

test('8. restoring guessed destinations or counting a pending receipt breaks the proof', async () => {
  const file = require.resolve('../public/forecast-card-period.js');
  const source = fs.readFileSync(file, 'utf8');
  const real = require.cache[file].exports, keep = { ...real };
  for (const [label, from, to, rows] of [
    ['unassigned minimum', 'if (mine.length !== 1) continue;',
      "if (!mine.length) { debit.inferred = { cardId: 'travelvisa' }; continue; }",
      [debit(20)]],
    ['pending issuer', "if (landing.pending || landing.tx.savingsPostingEvidence !== 'posted') continue;", '',
      [debit(20), landing('travelvisa', 20, { pending: true })]],
  ]) {
    const control = await read(rows);
    assert.equal(control.travel.minimumCovered.value, false, label);
    assert.equal(source.split(from).length, 2);
    const mutant = new Module(file, module);
    mutant.filename = file;
    mutant.paths = Module._nodeModulePaths(path.dirname(file));
    mutant._compile(source.replace(from, to), file);
    Object.assign(real, mutant.exports);
    try {
      const r = await read(rows, Forecast);
      assert.equal(r.travel.minimumCovered.value, true, 'MUTANT wrongly releases the minimum: ' + label);
    } finally { Object.assign(real, keep); }
  }
});

test('9. a covered minimum is no evidence about where an ambiguous debit landed (OD-044, #1831)', async () => {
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
});
