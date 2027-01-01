'use strict';
/* Count a bill and its bank debit once (OD-071 rank 1, #1698; owner priority, Dale, #821 7250055833; Grok Bot, rule 17,
 * Plan #6 thread, ts 1795922955.712329). The evidence boundary is Grok Bot's: a debit above the 1.5x bill range needs
 * Grok Bot's identification first, which is its deliberate `bill paid: <item name>` note line on the row. Lunch Money's
 * recurring match alone does not lift the range (the served-price contract of test-lunchmoney-bill-amounts,
 * #1510 review 7073788253, is unchanged). Then the one posted debit and its one scheduled occurrence count once: the
 * occurrence takes the posted amount (the excess above the plan is not suppressed), the debit leaves Other spending,
 * and the row shows no paid check ("payment not confirmed") until the exact `bill verified` line is on the payment.
 *
 * Before (main 727fe507): such a debit stayed in Other while its bill still deducted the plan, so Surplus fell by the
 * plan twice. Everything outside the boundary is unchanged and proved unchanged here.
 *
 *   1. The class: a posted debit above the range carrying the `bill paid:` note (alone or with this bill's own recurring
 *      id), from either household chequing account, at several amounts above the bound: linked once at the posted
 *      amount, out of Other, no check; Surplus falls by the debit once (hand-written cents).
 *   2. Exact `bill verified` authority kept: the same debit with the marker reads paid (check) at its own amount.
 *   3. Outside the boundary, as on main: no note (payee only, `bill verified` alone, the recurring match alone, on the
 *      row or the item), a changed original description, an
 *      outgoing e-transfer, an own-account transfer, a card payment, a credit, a Savings or card account, a note naming
 *      another bill, two deliberate links that disagree, an amount inside the range (incumbent path).
 *   4. Several debits for one occurrence: none is chosen alone over the others; one debit settles one occurrence only (the
 *      next month's still deducts its plan). That tied payments add up is set aside by name: the build does not do it yet.
 *   5. Expiry: a pending row that drops off restores nothing it took (bill still due at plan, nothing in Other).
 *   6. The served pages: the real Stack and Classic renderers print the bill once and Surplus once (existing words).
 *   7. Mutants: each guard removed is caught by a section above.
 * Invented world: test/acceptance/harness.js as of 2026-10-14, one invented service bill of $48.20 due Oct 12 on the
 * Bills account, invented recurring item 8811. Every expected figure is written by hand. No household value is read.
 * `node test/test-bill-above-range-tie.js` */
const { readProviderObserveSource } = require('./lib/engine-source');
const path = require('path');
const Module = require('module');
const F = require('../public/forecast.js');
const O = require('../scripts/provider-observe.js');
const H = require('./acceptance/harness.js');
const { readLivePage } = require('./lib/live-page-reading');

let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};

const ITEM = '8811';
const OTHER_ITEM = '8812';
const GLAZE = { id: 'glaze', label: 'Invented glaze service', amount: 48.20, frequency: 'monthly', day: 12, confidence: 'confirmed',
  payee: 'Invented glaze', rule: { lunchMoneyRecurringIds: [ITEM], lunchMoneyItemNames: ['Invented glaze service'] } };
const CLAY = { id: 'clay', label: 'Invented clay delivery', amount: 31.07, frequency: 'monthly', day: 20, confidence: 'confirmed',
  payee: 'Invented clay', rule: { lunchMoneyRecurringIds: [OTHER_ITEM], lunchMoneyItemNames: ['Invented clay delivery'] } };
const CARD = { id: 'travelvisa', providerId: 9004, role: 'revolving-credit', collection: 'debts', label: 'Invented card', value: 200 };
const NOTE = 'bill paid: Invented glaze service';
const tied = { raw: { recurring_id: Number(ITEM) } };
const confirmed = { ...tied, tags: [{ id: 8813, name: 'bill verified' }] };
// A September payment so the bill has an earlier tied payment, as a real bill does.
const september = H.lm({ date: '2026-09-12', amount: 48.20, category: 'Utilities', account: 'chequing-a', payee: 'Invented glaze',
  originalName: 'INVENTED GLAZE 7731', ...tied });
// The arithmetic cases use the Oct 9 pay already included in the observed Bills cash.
const payroll = H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' });
const pay = (amount, extra = {}) => H.lm({ date: '2026-10-12', amount, category: 'Utilities', account: 'chequing-a',
  payee: 'Invented glaze', originalName: 'INVENTED GLAZE 7731', ...extra });
const itemRead = (ids, providerId = ITEM) => ({ status: 'read', read: { unexpectedPaginationEvidence: false,
  requestedWindow: { startDate: '2026-09-01', endDate: '2026-10-14' },
  items: [{ providerId, status: 'reviewed', unavailableFields: [],
    matches: { expectedOccurrenceDates: [], missingTransactionDates: [], foundTransactions: ids.map(id => ({ date: '2026-10-12', transactionId: id })) } }] } });

// A complete read with several items: [[providerId, [transaction ids]], ...]; an id may repeat within one item.
const itemsRead = entries => ({ status: 'read', read: { unexpectedPaginationEvidence: false,
  requestedWindow: { startDate: '2026-09-01', endDate: '2026-10-14' },
  items: entries.map(([providerId, ids]) => ({ providerId, status: 'reviewed', unavailableFields: [],
    matches: { expectedOccurrenceDates: [], missingTransactionDates: [], foundTransactions: ids.map(id => ({ date: '2026-10-12', transactionId: id })) } })) } });

function worldOf(october, { recurring = null, card = false, bills = [GLAZE, CLAY], payrollPosted = true } = {}) {
  const w = H.baseWorld();
  w.bills = JSON.parse(JSON.stringify(bills));
  if (card) {
    w.accounts.push(CARD);
    w.debts = [{ id: 'travelvisa', label: 'Invented card', structure: 'Revolving', secured: false, balance: 200, pending: 0, rate: 0.2, limit: 3000 }];
  }
  if (recurring) w.recurringItems = recurring;
  w.transactions = payrollPosted ? [september, payroll, ...october] : [september, ...october];
  return w;
}
const cents = n => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) : null);
// The same reads the Budget page makes: Forecast.budgetRecommendInputs, then Forecast.recommend, the active pay period.
function run(october, opts) {
  const w = worldOf(october, opts);
  const { data, error } = H.dataOf(w);
  if (error) throw error;
  const rec = F.recommend(data.plan, data.meta.asOf, F.budgetRecommendInputs(data, { periods: [], settlementEvidence: null }));
  const view = rec.payPeriodViews.find(v => v.role === 'active');
  const row = (view.bills || []).find(b => b.id === 'glaze' && b.date === '2026-10-12');
  const other = (view.householdBudget || []).find(b => b.id === 'other-spending');
  const income = view.income.find(r => r.id === 'payroll');
  const packet = data.liveOverlay && data.liveOverlay.currentPeriodActuals;
  const linked = ((packet && packet.representedActuals) || []).filter(r => r.id === 'glaze' && r.date === '2026-10-12');
  const next = rec.payPeriodViews.flatMap(v => v.bills || []).find(b => b.id === 'glaze' && b.date === '2026-11-12');
  return {
    surplus: cents(view.stackSummary && view.stackSummary.surplus && view.stackSummary.surplus.amount),
    stackIncome: cents(view.stackSummary.income.total.amount),
    payrollActual: cents(income.actual),
    depositStatus: income.depositStatus,
    other: other ? cents(other.spent) : 0,
    otherRows: other ? (other.recon || []).length : 0,
    status: row && row.status,
    amount: row && cents(row.stackBillAmount),
    evidence: row && row.stackBillPaymentEvidence,
    check: row && row.stackBillPaid === true,
    remaining: row && cents(row.remaining),
    linked: linked.length,
    nextStatus: next && next.status,
    nextAmount: next && cents(next.amount),
  };
}
const show = r => JSON.stringify(r);
// A rule the build does not meet yet is set aside by name: printed, kept here, not run and never counted as passed.
const setAside = (name, rule, shows, check) => console.log(`  SET ASIDE  ${name} — rule: ${rule}; the page shows today: ${shows}`);
const ADD_UP = 'payments tied to one occurrence add up (OD-050, a bill paid in pieces)';
// Hand-written cents for this invented world. The active pay period is Oct 9 - Oct 22; nothing paid in October:
// Surplus = 1,400.00 pay - 400.00 household budget (300 + 100) - 48.20 glaze (Oct 12) - 31.07 clay (Oct 20) = 920.73.
const S0 = 92073;
const DUE = 4820;

console.log('0. Control: posted payroll and the planned bill');
{
  const none = run([]);
  ok(none.payrollActual === -140000 && none.stackIncome === 140000
    && none.surplus === S0 && none.status !== 'PAID' && none.other === 0 && none.linked === 0,
    'no October bill payment: glaze still due at its plan, nothing in Other, Surplus 920.73', show(none));
  const exact = run([pay(48.20)]);
  ok(exact.surplus === S0 && exact.status === 'PAID' && exact.other === 0 && exact.linked === 1,
    'control: an exact payee payment links (incumbent path), Surplus unchanged', show(exact));
}

console.log('1. An above-range debit Grok Bot identified by its note counts once, unconfirmed');
for (const [amount, label] of [[96.40, 'twice the plan'], [72.31, 'one cent above the 1.5x bound'], [250.00, 'five times the plan']]) {
  const c = cents(amount);
  // Counted once: Surplus = S0 - (debit - plan). Counted twice (main) would be S0 - debit.
  const once = S0 - (c - DUE);
  for (const [how, extra, opts] of [
    ['the `bill paid:` note', { notes: NOTE }, undefined],
    ['the note and this bill\'s own recurring id', { notes: NOTE, ...tied }, undefined],
    ['the note, listed under the item (foundTransactions)', { notes: NOTE, id: 880001 }, { recurring: itemRead([880001]) }],
    ['the note, paid from the Weekly account', { notes: NOTE, account: 'chequing-b' }, undefined],
    ['the note and recurring id, paid from the Weekly account', { notes: NOTE, ...tied, account: 'chequing-b' }, undefined],
  ]) {
    const r = run([pay(amount, extra)], opts);
    ok(r.linked === 1 && r.status === 'PAID' && r.amount === c && r.remaining === 0
      && r.other === 0 && r.otherRows === 0 && r.surplus === once
      // A note-tied payment is paid at the actual and the tick follows the tie (no confirmation wording).
      && r.evidence === 'posted-differs' && r.check === true,
    `${label} (${amount.toFixed(2)}), identified by ${how}: one link at ${amount.toFixed(2)}, out of Other, tick, Surplus ${(once / 100).toFixed(2)}`,
    show(r));
  }
}
{
  const r = run([pay(96.40, { notes: NOTE })]);
  ok(r.nextStatus !== 'PAID' && r.nextAmount === DUE,
    'one debit settles one occurrence: the November occurrence still deducts its plan of 48.20', show(r));
  const unpaid = run([pay(96.40, { notes: NOTE })], { payrollPosted: false });
  ok(unpaid.depositStatus === 'to-confirm' && unpaid.payrollActual === null
    // An overdue pay counts as $0 in Surplus until it is received: 0.00 - 400.00 - 96.40 - 31.07 = -527.47.
    && unpaid.stackIncome === null && unpaid.surplus === 0 - 40000 - 9640 - 3107
    && unpaid.linked === 1 && unpaid.status === 'PAID' && unpaid.amount === 9640 && unpaid.remaining === 0
    && unpaid.other === 0 && unpaid.otherRows === 0 && unpaid.evidence === 'posted-differs' && unpaid.check === true, // the tick follows the tie
    'without a qualified payroll deposit, Stack income is withheld, Surplus counts that pay as 0 and the above-range debit still links once', show(unpaid));
}

console.log('2. The exact `bill verified` line keeps its paid authority');
{
  const r = run([pay(96.40, { notes: NOTE + '\nbill verified' })]);
  ok(r.linked === 1 && r.amount === 9640 && r.check === true && r.evidence === 'posted-verified' && r.other === 0
    && r.surplus === S0 - 4820, 'tied and verified: paid (check) at 96.40, counted once', show(r));
  const withdrawn = run([pay(96.40, { notes: NOTE + '\nbill verified\nbill not verified' })]);
  // A later `bill not verified` withdraws the verification only. The note still ties the payment to the bill (OD-043), so
  // the tick stays and it is counted once: 920.73 - (96.40 - 48.20) = 872.53.
  ok(withdrawn.check === true && withdrawn.evidence === 'posted-differs' && withdrawn.surplus === S0 - 4820,
    'a later `bill not verified` line withdraws the verification; the note tie still pays, ticked, counted once', show(withdrawn));
  // Where the tag was needed for the tie (recurring link above the range, no note line), withdrawn leaves the bill due:
  // the 96.40 in Other sits under the 400 pot, so Surplus is 920.73.
  const due = run([pay(96.40, { ...confirmed, notes: 'bill verified\nbill not verified' })]);
  ok(due.linked === 0 && due.status !== 'PAID' && due.check === false && due.remaining === DUE && due.other === 9640 && due.surplus === S0,
    'the verification withdrawn where the tie needed it: the bill is due again', show(due));
}

console.log('3. Outside the boundary: unchanged from main (the debit stays in Other, the bill still due)');
{
  // 3.7: Budget deduction = max(total budgeted 400, total spent). The debit in Other (96.40 < 400) adds nothing, so the plan
  // still due is the only bill deduction and Surplus stays S0.
  for (const [label, txs, opts] of [
    ['payee only (no note)', [pay(96.40)]],
    ['`bill verified` alone, payee only (no note)', [pay(96.40, { notes: 'bill verified' })]],
    ['the row\'s recurring id alone (Lunch Money\'s automatic match)', [pay(96.40, tied)]],
    ['listed under the item alone (foundTransactions)', [pay(96.40, { id: 880002 })], { recurring: itemRead([880002]) }],
    ['the recurring id alone, from the Weekly account', [pay(96.40, { ...tied, account: 'chequing-b' })]],
    ['a changed original description, no tie', [pay(96.40, { payee: 'Invented kiln room', originalName: 'INVENTED KILN ROOM' })]],
    ['an outgoing e-transfer, with the note', [pay(96.40, { notes: NOTE, originalName: 'SEND E-TFR ***Q7Z' })]],
    ['a card payment, with the note', [pay(96.40, { notes: NOTE + '\ncard payment: Invented card' })], { card: true }],
    ['from Savings (not chequing), with the note', [pay(96.40, { notes: NOTE, account: 'savings' })]],
    ['a note naming another bill\'s item', [pay(96.40, { notes: 'bill paid: Invented other item' })]],
  ]) {
    const r = run(txs, opts);
    ok(r.linked === 0 && r.status !== 'PAID' && r.other === 9640
      // 3.3: a number is always shown (the #1980 null hold is gone); 3.7: Other under the 400 pot adds nothing.
      && r.surplus === S0,
      `${label}: not linked, 96.40 stays in Other, glaze still due (as on main)`, show(r));
  }
  const transfer = run([pay(96.40, { notes: NOTE, category: 'Transfer' })]);
  ok(transfer.linked === 0 && transfer.status !== 'PAID',
    'an own-account transfer (Transfer category), with the note: never the bill', show(transfer));
  const credit = run([pay(-96.40, { notes: NOTE })]);
  ok(credit.linked === 0 && credit.status !== 'PAID', 'a credit (refund) with the note: never the bill', show(credit));
  // Conflicting ledger identities fail closed (ChatGPT (Atlas) P1 on #1740 7251085887): the row stays on the incumbent
  // path, so an above-range debit is not linked and stays in Other.
  for (const [label, txs, opts] of [
    ['the note names glaze but the row\'s recurring id names clay', [pay(96.40, { notes: NOTE, raw: { recurring_id: Number(OTHER_ITEM) } })]],
    ['the note names glaze but clay\'s recurring item lists the row (foundTransactions)', [pay(96.40, { notes: NOTE, id: 880201 })],
      { recurring: itemRead([880201], OTHER_ITEM) }],
    ['a complete read lists the noted row under both glaze and clay (ambiguous listing)', [pay(96.40, { notes: NOTE, id: 880211 })],
      { recurring: itemsRead([[ITEM, [880211]], [OTHER_ITEM, [880211]]]) }],
    ['a complete read lists the noted row twice under glaze (ambiguous listing)', [pay(96.40, { notes: NOTE, id: 880212 })],
      { recurring: itemsRead([[ITEM, [880212, 880212]]]) }],
    ['the note names glaze and an `item:` line on the next line names clay', [pay(96.40, { notes: NOTE + '\nitem: Invented clay delivery' })]],
    ['the note names glaze and an `item:` part after ";" names clay', [pay(96.40, { notes: NOTE + '; item: Invented clay delivery' })]],
    ['the note names glaze and a second `bill paid:` line names clay', [pay(96.40, { notes: NOTE + '\nbill paid: Invented clay delivery' })]],
    ['the note names glaze but the row\'s category is clay\'s single-bill category', [pay(96.40, { notes: NOTE, category: 'Gifts' })],
      { bills: [GLAZE, { ...CLAY, rule: { ...CLAY.rule, lunchMoneyCategoryIds: ['107'], lunchMoneyCategoryNames: { 107: 'Gifts' } } }] }],
  ]) {
    const r = run(txs, opts);
    ok(r.linked === 0 && r.status !== 'PAID' && r.other === 9640,
      `${label}: conflicting identities, not linked, 96.40 stays in Other (as on main)`, show(r));
  }
  const sameItem = run([pay(96.40, { notes: NOTE + '\nitem: Invented glaze service', ...tied })]);
  ok(sameItem.linked === 1 && sameItem.amount === 9640 && sameItem.other === 0,
    'control: the note, an `item:` line and the recurring id all name glaze: linked once', show(sameItem));
  const sameFound = run([pay(96.40, { notes: NOTE, id: 880202 })], { recurring: itemRead([880202]) });
  ok(sameFound.linked === 1 && sameFound.amount === 9640, 'control: glaze\'s own recurring item lists the noted row: linked once', show(sameFound));
  const inRangeConflict = run([pay(48.20, { notes: NOTE + '\nitem: Invented clay delivery' })]);
  // Main 65f7565 reads this in-range row as glaze paid (posted-verified) with Surplus 920.73; #1740 does not change it.
  ok(inRangeConflict.linked === 1 && inRangeConflict.status === 'PAID' && inRangeConflict.evidence === 'posted-verified'
    && inRangeConflict.surplus === S0, 'inside the range the incumbent path decides a conflicting note exactly as on main', show(inRangeConflict));
  const inRange = run([pay(60.00, { notes: NOTE })]);
  ok(inRange.linked === 1 && inRange.check === true && inRange.amount === 6000 && inRange.surplus === S0 - 1180,
    'inside the range with the note: the incumbent tie (#1643) is unchanged, paid at 60.00', show(inRange));
  const inRangePayee = run([pay(60.00)]);
  // Payee history ties: paid at 60.00 with the tick (no confirmation wording).
  ok(inRangePayee.linked === 1 && inRangePayee.check === true && inRangePayee.evidence === 'posted-differs' && inRangePayee.amount === 6000,
    'inside the range, payee only: tied by payee history, counted at 60.00 with the tick', show(inRangePayee));
}

{
  // OD-089: a pending payment tied to the bill counts as paid, once, at its own amount.
  // By hand: 1,400 - 400 budget - 96.40 glaze - 31.07 clay = 872.53, the same as once it posts.
  const r = run([pay(96.40, { notes: NOTE, pending: true })]);
  ok(r.linked === 1 && r.status === 'PAID' && r.amount === 9640 && r.remaining === 0 && r.check === true && r.other === 0
    && r.surplus === S0 - (9640 - DUE), 'pending, with the note: tied, so paid once at 96.40 (OD-089)', show(r));
}

console.log('3b. Native recurring identity and verified amount are separate');
{
  const proven = run([pay(96.40, confirmed)]);
  ok(proven.linked === 1 && proven.check === true && proven.remaining === 0
    && proven.amount === 9640 && proven.other === 0 && proven.surplus === S0 - DUE,
    'the exact tag on the native linked debit settles once at the full actual', show(proven));
  for (const [label, extra, opts] of [
    ['tag and a claimed single-bill category without a native link', { tags: confirmed.tags },
      { bills: [{ ...GLAZE, rule: { ...GLAZE.rule, lunchMoneyCategoryIds: [{ id: '104', name: 'Utilities' }] } }, CLAY] }],
    ['a recurring id claimed by two different bill rules', confirmed,
      { bills: [GLAZE, { ...CLAY, day: 12, rule: { ...CLAY.rule, lunchMoneyRecurringIds: [ITEM] } }] }],
    ['lookalike tag', { ...tied, tags: [{ name: 'Bill Verified' }] }],
    ['withdrawn verification', { ...confirmed, notes: 'bill not verified' }],
    ['conflicting recurring listings', { ...confirmed, id: 880213 },
      { recurring: itemsRead([[ITEM, [880213]], [OTHER_ITEM, [880213]]]) }],
    ['group parent', { ...confirmed, raw: { ...tied.raw, is_group_parent: true } }],
  ]) {
    const r = run([pay(96.40, extra)], opts);
    ok(r.linked === 0 && r.check === false, label + ' cannot settle or earn a check', show(r));
  }
  const pendingProven = run([pay(96.40, { ...confirmed, pending: true })]);
  ok(pendingProven.linked === 1 && pendingProven.check === true && pendingProven.remaining === 0
    && pendingProven.amount === 9640 && pendingProven.other === 0 && pendingProven.surplus === S0 - (9640 - DUE),
    'the same tagged, linked debit while still pending counts as paid once (OD-089)', show(pendingProven));
  const pairedBill = { ...GLAZE, rule: { ...GLAZE.rule, settlementFrom: 'lunchmoney-matched-occurrences' } };
  const pairedDebit = pay(96.40, { ...confirmed, date: '2026-10-13', id: 880214 });
  const providerPair = itemRead([880214]);
  const matches = providerPair.read.items[0].matches;
  matches.expectedOccurrenceDates = ['2026-10-12'];
  matches.foundTransactions[0].date = pairedDebit.date;
  const paired = run([pairedDebit], { bills: [pairedBill, CLAY], recurring: providerPair });
  ok(paired.linked === 1 && paired.check === true && paired.remaining === 0 && paired.other === 0,
    'opted-in rule uses the provider-paired due date even though the verified debit posted later', show(paired));
  const unpaired = run([pay(96.40, confirmed)], { bills: [pairedBill, CLAY] });
  ok(unpaired.linked === 0 && unpaired.check === false,
    'above-plan amount cannot force an opted-in rule onto an unproved date', show(unpaired));
  const competing = run([pay(96.40, confirmed), pay(88.00, confirmed)]);
  ok(competing.amount !== 9640 && competing.amount !== 8800,
    'two verified debits for one occurrence: neither is chosen alone as the payment', show(competing));
  // By hand: 96.40 + 88.00 = 184.40 paid; Surplus = 920.73 - (184.40 - 48.20) = 784.53.
  setAside('two-verified-debits-add-up', ADD_UP, 'the bill still due, both debits in Other, Surplus 920.73', () => {
    ok(competing.linked >= 1 && competing.status === 'PAID' && competing.amount === 9640 + 8800 && competing.remaining === 0
      && competing.other === 0 && competing.surplus === S0 - (9640 + 8800 - DUE), 'two verified debits add up', show(competing));
  });
}

console.log('4. Several debits for one occurrence');
{
  const two = run([pay(96.40, { notes: NOTE }), pay(88.00, { notes: NOTE })]);
  ok(two.amount !== 9640 && two.amount !== 8800,
    'two above-range noted debits the same day: neither is chosen alone as the payment', show(two));
  setAside('two-noted-debits-add-up', ADD_UP, 'the bill still due, both debits in Other, Surplus 920.73', () => {
    ok(two.status === 'PAID' && two.amount === 9640 + 8800 && two.remaining === 0 && two.other === 0
      && two.surplus === S0 - (9640 + 8800 - DUE), 'two above-range noted debits add up: paid at 184.40', show(two));
  });
  const beside = run([pay(96.40, { notes: NOTE }), pay(48.20)]);
  ok(beside.status === 'PAID' && beside.remaining === 0 && beside.check === true && beside.amount !== 9640,
    'beside an exact payee debit: the bill is paid, and the above-range debit is not chosen alone over the exact one', show(beside));
  // By hand: 96.40 + 48.20 = 144.60 paid; Surplus = 920.73 - 96.40 = 824.33.
  setAside('noted-and-exact-debits-add-up', ADD_UP, 'paid at 48.20, the 96.40 in Other, Surplus 920.73', () => {
    ok(beside.amount === 9640 + 4820 && beside.other === 0 && beside.surplus === S0 - 9640,
      'beside an exact payee debit both add up: paid at 144.60', show(beside));
  });
}

console.log('5. A pending row that drops off restores the deduction');
{
  const day1 = run([pay(96.40, { notes: NOTE, pending: true, id: 880101 })]);
  const day2 = run([]);
  // OD-089: while the noted pending row is there the bill is paid at 96.40; if the row drops off, the plan is held again.
  ok(day1.linked === 1 && day1.status === 'PAID' && day1.amount === 9640 && day1.other === 0 && day1.surplus === S0 - (9640 - DUE)
    && day2.linked === 0 && day2.status !== 'PAID' && day2.surplus === S0 && day2.other === 0,
    'above range: the noted pending row pays the bill once, and once gone the bill is due at its plan again', show([day1, day2]));
  const tiedPending = run([pay(48.20, { notes: NOTE, pending: true, id: 880102 })]);
  const gone = run([]);
  ok(tiedPending.evidence === 'sorted-pending' && tiedPending.status === 'PAID' && tiedPending.check === true
    && tiedPending.remaining === 0 && tiedPending.other === 0 && tiedPending.surplus === S0
    && gone.status !== 'PAID' && gone.surplus === S0 && gone.other === 0,
    'inside the range: a sorted pending payment of the plan counts as paid once; once it drops off the deduction is back at plan', show([tiedPending, gone]));
}

console.log('6. The served page (the real Stack renderers)');
async function pages() {
  const w = () => worldOf([pay(96.40, { notes: NOTE })]);
  const untied = () => worldOf([pay(96.40)]);
  await H.withBudget(w(), async p => {
    const t = await p.stackText();
    // Whole dollars on the page (owner, Dale, 2026-12-29, #2765), from the amount to the cent.
    const { surplus } = await readLivePage(p);
    ok(surplus === '$872.53' && /Surplus after deductions\s*\n\s*\+\$873(?![\d.])/.test(t), 'Stack: Surplus after deductions +$873, from 872.53 (920.73 - 48.20 excess)', surplus + ' ' + t.match(/Surplus after deductions\s*\n[^\n]*/)?.[0]);
    ok(/Bills\s*\n\s*\$96 \/ \$127\b/.test(t), 'Stack Bills card: $96 / $127 (the 96.40 glaze paid; 31.07 clay due)', t.match(/Bills\s*\n\s*\$[^\n]*\/[^\n]*/)?.[0]);
  });
  await H.withBudget(untied(), async p => {
    const t = await p.stackText();
    const { surplus } = await readLivePage(p);
    ok(surplus === '$920.73' && /Surplus after deductions\s*\n\s*\+\$921(?![\d.])/.test(t), 'Stack, untied control: +$921, from 920.73 (3.7: the 96.40 in Other sits under the 400 pot; the plan stays due)',
      surplus + ' ' + t.match(/Surplus after deductions\s*\n[^\n]*/)?.[0]);
  });
}

function mutant(label, anchor, replacement, check) {
  const FILE = path.join(__dirname, '..', 'scripts', 'provider-observe.js');
  const source = readProviderObserveSource(FILE);
  if (source.split(anchor).length !== 2) throw new Error(`mutant anchor not found exactly once: ${label}`);
  const mod = new Module(FILE, module);
  mod.filename = FILE;
  mod.paths = Module._nodeModulePaths(path.dirname(FILE));
  mod._compile(source.replace(anchor, replacement), FILE.replace(/\.js$/, '-mutant.js'));
  const real = { ...O };
  Object.assign(O, mod.exports);
  try { check(); } finally { Object.assign(O, real); }
}

// The hosted npm test jobs install no browser library: section 6 runs where Playwright is available and is skipped,
// said so, where it is not. Every other section runs everywhere.
function hasBrowser() {
  try { require.resolve('playwright'); return true; } catch { return false; }
}

(async () => {
  if (hasBrowser() && process.env.ATLAS_SKIP_BROWSER !== '1') {
    try { await pages(); } finally { await H.closeBrowser(); }
  } else console.log('  SKIP  page cases: Playwright Chromium is not available here');
  console.log('7. Mutants: each guard removed is caught');
  mutant('admission off', 'return !!admission && aboveRangeTiedBillDebit(', 'return false && aboveRangeTiedBillDebit(', () => {
    const r = run([pay(96.40, { notes: NOTE })]);
    ok(r.linked === 0 && r.other === 9640, 'MUTANT (no above-range admission): counted twice again, which section 1 rejects', show(r));
  });
  mutant('paidTie kept', '&& occurrenceWithinBillRange(candidate.id', '&& (() => true)(candidate.id', () => {
    const r = run([pay(96.40, { notes: NOTE })]);
    ok(r.evidence === 'posted-verified',
      'MUTANT (tie kept on an above-range link): the unverified debit reads as verified, which section 1 rejects', show(r));
  });
  mutant('identity not required', '  if (!tiedByNote && !tiedByNative) return false;\n', '', () => {
    const r = run([pay(96.40)]);
    ok(r.linked === 1, 'MUTANT (no note required): a payee-only above-range debit links, which section 3 rejects', show(r));
  });
  mutant('recurring match enough', '&& exactBillVerifiedTag(tx.tags) && lastBillVerification',
    '&& lastBillVerification', () => {
      const r = run([pay(96.40, tied)]);
      ok(r.linked === 1, 'MUTANT (the automatic recurring match lifts the range): links, which section 3 rejects', show(r));
    });
  mutant('e-transfer allowed', '|| outgoingETransferDescriptorIdentity(tx.originalName)) return false;', ') return false;', () => {
    const r = run([pay(96.40, { notes: NOTE, originalName: 'SEND E-TFR ***Q7Z' })]);
    ok(r.linked === 1, 'MUTANT (e-transfer not excluded): the noted e-transfer links, which section 3 rejects', show(r));
  });
  mutant('card payment allowed', '&& !flags.cardPaymentNoteDestination && ', '&& ', () => {
    const r = run([pay(96.40, { notes: NOTE + '\ncard payment: Invented card' })], { card: true });
    ok(r.linked === 1, 'MUTANT (card payment not excluded): the noted card payment links, which section 3 rejects', show(r));
  });
  mutant('two candidates', 'if (list.length < 2 || !list.some(hit => hit && hit.aboveRangeTie === true)) continue;', 'continue;', () => {
    const r = run([pay(96.40, { notes: NOTE }), pay(48.20)]);
    ok(r.amount === 9640,
      'MUTANT (no sole-candidate rule): the above-range debit alone takes the occurrence, which section 4 rejects', show(r));
  });
  mutant('conflicting recurring link', '  if (linkedTo && !recurringIds.includes(linkedTo)) return true;\n', '', () => {
    const r = run([pay(96.40, { notes: NOTE, raw: { recurring_id: Number(OTHER_ITEM) } })]);
    ok(r.linked === 1, 'MUTANT (another item\'s recurring link allowed): the conflicted row links, which section 3 rejects', show(r));
  });
  mutant('conflicting item listing', '  if (foundUnder && !recurringIds.includes(String(foundUnder))) return true;\n', '', () => {
    const r = run([pay(96.40, { notes: NOTE, id: 880203 })], { recurring: itemRead([880203], OTHER_ITEM) });
    ok(r.linked === 1, 'MUTANT (another item\'s foundTransactions allowed): the conflicted row links, which section 3 rejects', show(r));
  });
  mutant('ambiguous item listing', '  if (LM_FOUND_AMBIGUOUS.has(tx)) return true;\n', '', () => {
    const r = run([pay(96.40, { notes: NOTE, id: 880213 })], { recurring: itemsRead([[ITEM, [880213]], [OTHER_ITEM, [880213]]]) });
    ok(r.linked === 1, 'MUTANT (an ambiguous item listing read as no listing): the row links, which section 3 rejects', show(r));
  });
  mutant('conflicting item note', '  if (!allowForeignNote && [...names].some(name => !own.includes(name))) return true;\n', '', () => {
    const r = run([pay(96.40, { notes: NOTE + '\nitem: Invented clay delivery' })]);
    ok(r.linked === 1, 'MUTANT (another item name in the note allowed): the conflicted row links, which section 3 rejects', show(r));
  });
  mutant('conflicting category', '  return categoryClaimedElsewhere(rule, categoryId);\n}', '  return false;\n}', () => {
    const r = run([pay(96.40, { notes: NOTE, category: 'Gifts' })],
      { bills: [GLAZE, { ...CLAY, rule: { ...CLAY.rule, lunchMoneyCategoryIds: ['107'], lunchMoneyCategoryNames: { 107: 'Gifts' } } }] });
    ok(r.linked === 1, 'MUTANT (another bill\'s category allowed): the conflicted row links, which section 3 rejects', show(r));
  });
  mutant('pending allowed', "  if (!tx || typeof tx !== 'object' || tx.pending === true) return false;\n  if (!rule || rule.direction",
    "  if (!tx || typeof tx !== 'object') return false;\n  if (!rule || rule.direction", () => {
      const r = run([pay(96.40, { notes: NOTE, pending: true })]);
      // A tied pending row counts once (OD-089, section 1). This records what the served path does without the guard.
      console.log(`  INFO  MUTANT (pending allowed): ${r.linked ? 'links a pending row' : 'no change through the served path'} — ${show(r)}`);
    });
  const helper = O.__aboveRangeTiedBillDebit;
  ok(typeof helper === 'function', 'the above-range predicate is exposed for this check');
  if (typeof helper === 'function') {
    const plan = { bills: [{ id: 'glaze' }], obligations: [{ id: 'card-minimum' }] };
    const rule = { eventId: 'glaze', direction: 'debit', lunchMoneyItemNames: ['Invented glaze service'] };
    const tx = { amount: '96.40', notes: NOTE, pending: false, originalName: 'INVENTED GLAZE 7731' };
    ok(helper(rule, tx, plan, null) === true, 'helper: a posted noted debit on a plan bill rule qualifies');
    ok(helper({ ...rule, lunchMoneyRecurringIds: [ITEM] }, { ...tx, notes: null, recurringId: ITEM }, plan, null) === false,
      'helper: the recurring match alone does not qualify');
    ok(helper(rule, { ...tx, notes: NOTE + '\nbill paid: Invented clay delivery' }, plan, null) === false,
      'helper: a note naming two items does not qualify');
    ok(helper({ ...rule, eventId: 'card-minimum' }, tx, plan, null) === false, 'helper: a card minimum (not a plan bill) never qualifies');
    ok(helper({ ...rule, settlesWhen: 'schedule-trust-on-due' }, tx, plan, null) === false, 'helper: a schedule rule never qualifies');
    ok(helper({ ...rule, transactionKind: 'transfer' }, tx, plan, null) === false, 'helper: a transfer rule never qualifies');
    ok(helper(rule, { ...tx, pending: true, notes: null }, plan, null) === false, 'helper: an untied pending row never qualifies (OD-089)');
    ok(helper(rule, { ...tx, amount: '-96.40' }, plan, null) === false, 'helper: a credit never qualifies');
    ok(helper(rule, { ...tx, kind: 'payment' }, plan, null) === false, 'helper: a payment-kind row never qualifies');
    ok(helper(rule, { ...tx, excludeFromTotals: true }, plan, null) === false, 'helper: a transfer-shaped row never qualifies');
  }
  console.log(`\n${failures ? 'FAIL' : 'PASS'} Bill above range, tied: counted once (${checks - failures}/${checks})`);
  if (failures) process.exit(1);
})().catch(e => { console.error(e); process.exit(1); });
