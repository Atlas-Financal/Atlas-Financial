'use strict';
/* Stack Wallet Bills card: paid / owed (Dale, 2026-11-20: "bills needs the paid/owed").
 *
 * Forecast publishes stackSummary.bills.paid: the Bills part ('other': no mortgage, no card minimums) that the
 * payment evidence confirms paid. One rule decides "confirmed paid" (stackBillPaidEvidence: 'posted-equal', a posted
 * payment of exactly the plan, #1465; or 'posted-verified', Grok Bot's "bill verified" note, #1497): it sets each
 * marked row's stackBillPaid, which the card's check reads, so paid is the sum of the checked rows by construction.
 * Trust (lead rulings, 2026-11-20): nothing checked is 0 with the split's own trust; otherwise the weakest of the paid
 * rows' own amount trust; withheld (null, 'unavailable', a reason) when the split, the marks or a paid row's trust is
 * unpublished. With incomplete period coverage under Budget's actuals gate, a positive sum of checked rows is
 * estimated (OD-045). An unread period, or incomplete coverage with no positive checked sum, withholds paid
 * (ATLAS REVIEWER 2, 7053664784). A later period can still read 0. The card prints paid / owed and fills its bar
 * through the shell's shared barWidth.
 *
 * A payment below the plan pays a bill only when the ledger ties it (the recurring link, the bill's note, or its own payment
 * history): the bill is then paid at what left the account (OD-050), a pending one too (OD-089). An untied payment pays
 * nothing. A bill marked fixed keeps its remainder and is not checked; the piece that has posted counts in Bills paid.
 *
 * Proof, independent of the publisher: invented acceptance-harness households with two Bills rows, hydro 90 and
 * internet 60, both in the Oct 9-22 period, their answers worked by hand; the Budget-surface household with a paid
 * mortgage (Bills paid stays 0); every invented figures input, through the real card; the trust rules on hand-built
 * periods; and mutants of the rule, the part filter, the trust and the card's check. Invented numbers only.
 *   node test/test-stack-bills-paid.js
 */
const fs = require('fs');
const path = require('path');
const F = require('../public/forecast.js');
const H = require('./acceptance/harness.js');
const fx = require('./fixtures/budget-surface-data');
const Snap = require('../scripts/figures-snapshot.js');

let checks = 0, failures = 0;
const ok = (cond, label, detail = '') => {
  checks++;
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail !== '' ? ' — ' + detail : ''}`);
};
const cents = v => Math.round(v * 100);
// The evidence the paid check shows, written out here (not read from Forecast): #1465 and #1497.
const PAID_EVIDENCE = new Set(['posted-equal', 'posted-verified']);
const {
  readForecastPageProbe,
  compileForecastPageProbe,
  replaceForecastPageProbeSource: replaceOnce,
  exposeForecastPageProbe,
} = require('./lib/engine-source');
const SOURCE = Object.fromEntries(Object.entries(readForecastPageProbe())
  .map(([key, source]) => [key, source.replace(/\r\n/g, '\n')]));
const EXPORT = "  if (typeof module !== 'undefined' && module.exports) module.exports = Forecast;";
let compiled = 0;
const compile = sources => compileForecastPageProbe(sources, module, 'bills-paid-' + (++compiled));

// The cards as the Stack shell loads them (its trust rule and its one bar ratio).
const shellBox = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, console };
require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-shell.js'), 'utf8'), shellBox);
const shell = shellBox.window.StackBlocks;
const STACK = { register: () => {}, isEstimated: shell.isEstimated, estClass: shell.estClass, budgetTrust: shell.budgetTrust, barWidth: shell.barWidth, money: shell.money, pairMoney: shell.pairMoney };
const CARDS_FILE = path.join(__dirname, '..', 'public', 'stack-cards.js');
function loadCards(source) {
  const box = { module: { exports: {} }, window: { StackBlocks: STACK }, StackBlocks: STACK };
  box.exports = box.module.exports;
  require('vm').runInNewContext(source, box);
  return box.module.exports.buildCardsHTML ? box.module.exports : box.window.StackCards;
}
const CARDS = loadCards(fs.readFileSync(CARDS_FILE, 'utf8'));
const billsCard = (view, cards = CARDS) => cards.buildCardsHTML({ data: {}, plan: {}, recommendation: { payPeriodViews: [view] },
  selectedPeriodKey: view.start, Forecast: {} }).split('data-stack-card="bills"')[1].split('</details>')[0];
const text = h => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
// The head's visible text (screen-reader-only words, sc-sr, are not shown).
const headOf = h => { const sum = h.slice(h.indexOf('<summary'), h.indexOf('</summary>')).replace(/<span class="sc-sr">[^<]*<\/span>/g, ''); return text(sum.slice(sum.indexOf('>') + 1)); };
const barOf = h => (/<span class="sc-bar[^"]*" aria-hidden="true"><i style="width:([^%]*)%">/.exec(h.split('</summary>')[0]) || [])[1];
// The checked rows of a rendered Bills card, matched back to Forecast's rows by their sheet target.
const checkedCents = (view, h) => {
  const rows = (view.bills || []).filter(r => r && r.stackBillPart === 'other');
  return h.split('<li class="sc-row sc-bill').slice(1).map(x => x.split('</li>')[0]).reduce((sum, li, i) =>
    sum + (li.includes('class="sc-check"') ? cents(rows[i].stackBillAmount) : 0), 0);
};

// ---- 1. Invented households, answers by hand ----
console.log('1. Two Bills rows, hydro 90 (Oct 12) and internet 60 (Oct 13), in the Oct 9-22 period');
// Rule 2 (TL ruling, MIG-C4 item 7): a name alone never settles a bill. Each bill names its Lunch Money item, and a payment that
// settles it carries the ledger's deliberate item link ("item: <name>" note, Grok rule 4); `pay` alone is a payee-name-only row.
const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12, confidence: 'confirmed', payee: 'Invented hydro',
  rule: { lunchMoneyItemNames: ['Invented hydro'], lunchMoneyRecurringIds: ['7001'] } };
const NET = { id: 'internet', label: 'Invented internet', amount: 60, frequency: 'monthly', day: 13, confidence: 'confirmed', payee: 'Invented internet',
  rule: { lunchMoneyItemNames: ['Invented internet'] } };
const pay = (payee, date, amount, extra = {}) => H.lm({ date, amount, category: 'Utilities', account: 'chequing-a', payee, ...extra });
const paidTo = (payee, date, amount, extra = {}) => pay(payee, date, amount, { ...extra, notes: 'item: ' + payee + (extra.notes ? ';\n' + extra.notes : '') });
// The ledger's other deliberate tie, the "bill paid: <item>" note line: it links a payment of another amount than the plan too
// (the item note's amount gate does not apply), so a differing posted payment is the bill's, posted-differs until Grok Bot verifies it.
const billPaid = (payee, date, amount, extra = {}) => pay(payee, date, amount, { ...extra, notes: 'bill paid: ' + payee + (extra.notes ? '\n' + extra.notes : '') });
function world(Forecast, payments, packetOf = p => p, start = '2026-10-09', extraPayments = [], { fixed = false } = {}) {
  const w = H.baseWorld(); w.bills = [HYDRO, NET];
  w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a', payee: 'Invented employer' }), ...payments, ...extraPayments];
  const o = H.observe(w); if (o.error) throw o.error;
  // No history derives the fixed flag, so a fixed bill carries it on the served plan.
  if (fixed) o.plan.bills.find(b => b.id === 'hydro').amountFixed = true;
  const packet = packetOf(o.packet);
  const rec = Forecast.recommend(o.plan, w.asOf, packet ? { currentPeriodActuals: packet } : {});
  return rec.payPeriodViews.find(v => v.start === start);
}
const CASES = [
  // [label, payments, paid, trust (null: no rule states it), checked rows, Bills owed (150 unless stated), earlier payments]
  ['all paid: both posted at their planned amount', [paidTo('Invented hydro', '2026-10-12', 90), paidTo('Invented internet', '2026-10-13', 60)], 150, 'calculated', ['hydro', 'internet']],
  ['none paid: no payment seen (a known 0, calculated)', [], 0, 'calculated', []],
  ['some paid with one pending: hydro posted 90, internet pending 60', [paidTo('Invented hydro', '2026-10-12', 90), pay('Invented internet', '2026-10-13', 60, { pending: true })], 90, 'calculated', ['hydro']],
  ['a posted 40 tied by its note is paid at 40: hydro 40, internet posted 60', [billPaid('Invented hydro', '2026-10-12', 40), paidTo('Invented internet', '2026-10-13', 60)], 100, 'calculated', ['hydro', 'internet'], 100],
  // Rule 2 (hand value): the same two payments at their planned amounts, tied by payee name only, settle nothing: paid 0 of 150.
  ['rule 2: both posted at plan with the payee name only, no item link', [pay('Invented hydro', '2026-10-12', 90), pay('Invented internet', '2026-10-13', 60)], 0, 'calculated', []],
  ['a posted 40 tied by the recurring link is paid at 40', [pay('Invented hydro', '2026-10-12', 40, { raw: { recurring_id: 7001 } }), paidTo('Invented internet', '2026-10-13', 60)], 100, 'calculated', ['hydro', 'internet'], 100],
  ['a posted 40 that nothing ties pays nothing', [pay('Invented hydro', '2026-10-12', 40), paidTo('Invented internet', '2026-10-13', 60)], 60, 'calculated', ['internet']],
  ['a posted 40 against three earlier payments of 90 is not tied by history', [pay('Invented hydro', '2026-10-12', 40), paidTo('Invented internet', '2026-10-13', 60)], 60, 'calculated', ['internet'], 150,
    ['2026-07-12', '2026-08-12', '2026-09-12'].map(date => paidTo('Invented hydro', date, 90))],
  // A pending amount can still change until it posts, so its trust is 'estimated'; the money and the paid mark are as posted.
  ['a pending 40 tied by its note is paid at 40', [billPaid('Invented hydro', '2026-10-12', 40, { pending: true }), paidTo('Invented internet', '2026-10-13', 60)], 100, 'estimated', ['hydro', 'internet'], 100],
  ['a pending 40 that nothing ties pays nothing', [pay('Invented hydro', '2026-10-12', 40, { pending: true }), paidTo('Invented internet', '2026-10-13', 60)], 60, 'calculated', ['internet']],
];
// #1497: Grok Bot's "bill verified" note confirms a differing posted payment, counted at what was paid (hydro 40): it is
// checked and paid, and owed follows the counted amount (40 + 60 = 100).
{
  const v = world(F, [billPaid('Invented hydro', '2026-10-12', 40, { notes: 'bill verified' }), paidTo('Invented internet', '2026-10-13', 60)]);
  const b = v.stackSummary.bills, h = billsCard(v);
  ok(b.other === 100 && b.paid === 100 && b.paidTrust === 'calculated', 'a "bill verified" hydro posted 40 is paid at 40: paid 100 of 100', JSON.stringify(b));
  ok(checkedCents(v, h) === 10000 && headOf(h) === 'Bills $100 / $100', 'the card checks both rows and prints "Bills $100 / $100"', headOf(h));
  // Rule 2 (hand value): Grok Bot's note carries no bill name, so on payee-name-only rows it links nothing: Bills stays 90 + 60 = 150, paid 0.
  const n = world(F, [pay('Invented hydro', '2026-10-12', 40, { notes: 'bill verified' }), pay('Invented internet', '2026-10-13', 60)]);
  const nb = n.stackSummary.bills, nh = billsCard(n);
  ok(nb.other === 150 && nb.paid === 0 && nb.paidTrust === 'calculated' && checkedCents(n, nh) === 0 && headOf(nh) === 'Bills $0 / $150',
    'rule 2: a "bill verified" note on payee-name-only rows settles nothing: paid 0 of 150', JSON.stringify(nb));
}
function caseResult(Forecast, payments, cards = CARDS, extraPayments = [], opts = {}) {
  const v = world(Forecast, payments, p => p, '2026-10-09', extraPayments, opts);
  const b = v && v.stackSummary && v.stackSummary.bills;
  const h = billsCard(v, cards);
  return { v, b, h, head: headOf(h), bar: barOf(h), checked: (v.bills || []).filter(r => r.stackBillPart === 'other' && r.stackBillPaid).map(r => r.id),
    checkedOnCard: checkedCents(v, h) };
}
for (const [label, payments, paid, trust, checked, owed = 150, earlier = []] of CASES) {
  const r = caseResult(F, payments, CARDS, earlier);
  ok(r.b && r.b.other === owed && r.b.paid === paid && r.b.paidTrust === trust && !('paidReason' in r.b),
    `${label}: paid ${paid} of ${owed}, ${trust}`, JSON.stringify(r.b));
  ok(JSON.stringify(r.checked) === JSON.stringify(checked), `${label}: the checked rows are ${checked.join(', ') || 'none'}`, JSON.stringify(r.checked));
  ok(r.checkedOnCard === cents(paid), `${label}: paid is exactly the sum of the rows the card checks`, `${r.checkedOnCard / 100} / ${paid}`);
  const want = `Bills $${paid} / $${owed}`;
  ok(r.head === want, `${label}: the head prints "${want}"`, r.head);
  ok(Number(r.bar) === paid / owed * 100, `${label}: the bar fills ${paid}/${owed}`, r.bar);
}
// A fixed bill keeps its remainder: the noted 40 on the fixed 90 does not check it, and the whole 90 stays in Bills owed.
const FIXED = [billPaid('Invented hydro', '2026-10-12', 40), paidTo('Invented internet', '2026-10-13', 60)];
{
  const r = caseResult(F, FIXED, CARDS, [], { fixed: true });
  const hydro = r.v.bills.find(row => row.id === 'hydro');
  ok(r.b.other === 150 && r.b.paid === 100 && r.b.paidTrust === 'calculated' && JSON.stringify(r.checked) === '["internet"]'
    && r.checkedOnCard === 6000 && r.head === 'Bills $100 / $150' && hydro.remaining === 50,
  'a noted 40 on a fixed 90 bill: 50 still held, not checked, the posted 40 counts: paid 100 of 150', JSON.stringify([r.b.paid, r.b.other, r.checked, hydro.remaining, r.head]));
}

// ---- 1b. Partial period coverage and the unread-ledger guard ----
console.log('1b. Incomplete period coverage: checked payments stand; an unread zero is withheld');
const BOTH = [paidTo('Invented hydro', '2026-10-12', 90), paidTo('Invented internet', '2026-10-13', 60)];
const shortenedWindow = p => ({ ...p, coverageStart: '2026-10-11' });
const partialRead = Forecast => world(Forecast, BOTH, shortenedWindow);
const hasEstimatedPaid = bills => bills.other === 150 && bills.paid === 150
  && bills.paidTrust === 'estimated' && !('paidReason' in bills);
const hasWithheldPaid = bills => bills.paid === null && bills.paidTrust === 'unavailable'
  && typeof bills.paidReason === 'string';
{
  const v = partialRead(F), b = v.stackSummary.bills, h = billsCard(v);
  const paidRows = v.bills.filter(r => r.stackBillPart === 'other' && r.stackBillPaid);
  ok(v.budgetProgress.coverage.complete === false && paidRows.length === 2
    && paidRows.every(r => r.stackBillPaymentEvidence === 'posted-equal' && r.stackBillAmountTrust === 'calculated'),
    'the ledger window misses the period start and still proves the two posted payments');
  ok(hasEstimatedPaid(b), 'the two confirmed payments of 90 and 60 total 150, estimated', JSON.stringify(b));
  ok(headOf(h) === 'Bills $150 / $150' && checkedCents(v, h) === 15000 && Number(barOf(h)) === 100,
    'the real card renders the amount and checks both bills', headOf(h));
}
const UNREAD = [
  // [label, packet transform, period start]
  ['no ledger packet at all', () => null, '2026-10-09'],
  ['transaction coverage marked incomplete (both exact payments present)', p => ({ ...p, transactionCoverage: 'incomplete' }), '2026-10-09'],
  ['coverage through Oct 13 lags Oct 14 (both exact payments present)', p => ({ ...p, coverageThrough: '2026-10-13' }), '2026-10-09'],
  ['a past period (Jul 31-Aug 13) before the ledger window (Sep 1 on)', p => p, '2026-07-31'],
];
for (const [label, packetOf, start] of UNREAD) {
  const v = world(F, BOTH, packetOf, start), b = v.stackSummary.bills, h = billsCard(v);
  ok(b.other === 150 && hasWithheldPaid(b),
    `${label}: paid is withheld, not 0 (Bills owed 150)`, JSON.stringify(b));
  ok(!(v.budgetProgress.coverage && v.budgetProgress.coverage.complete === true), `${label}: Budget's own actuals gate is not complete there too`);
  ok(/—/.test(headOf(h)) && !/\$0/.test(headOf(h)) && Number(barOf(h)) === 0, `${label}: the head prints a dash and an empty bar`, headOf(h));
}
{
  // A past period inside the window, its hydro posted at plan on Sep 12: paid shows it.
  const v = world(F, BOTH, p => p, '2026-09-11', [paidTo('Invented hydro', '2026-09-12', 90)]), b = v.stackSummary.bills;
  ok(b.other === 150 && b.paid === 90 && b.paidTrust === 'calculated', 'a past period inside the window shows its posted payment (90 of 150)', JSON.stringify(b));
  // A later period (Nov 6-19) owes both bills and cannot have paid them yet: 0 with the split's own trust.
  const later = world(F, BOTH, p => p, '2026-11-06').stackSummary.bills;
  ok(later.other === 150 && later.paid === 0 && later.paidTrust === later.trust, 'a later period reads 0 of 150, with the split\'s trust', JSON.stringify(later));
  const laterNoPacket = world(F, BOTH, () => null, '2026-11-06').stackSummary.bills;
  ok(laterNoPacket.paid === 0, 'a later period reads 0 even with no ledger packet (nothing can be paid yet)', JSON.stringify(laterNoPacket));
}

// ---- 2. A paid mortgage and a card minimum never enter Bills paid ----
console.log('2. The Budget-surface household: mortgage 1,400 paid, a card minimum; Bills is hydro 120 + internet 85');
{
  const d = fx.served({ mortgageObligation: true });
  const v = F.recommend(d.plan, d.meta.asOf, { ...d.liveOverlay, debts: d.debts }).payPeriodViews.find(p => p.timelineRole === 'current');
  const b = v.stackSummary.bills, rows = v.bills.filter(r => r.stackBillPart);
  ok(b.other === 205 && b.paid === cents(rows.filter(r => r.stackBillPart === 'other' && r.stackBillPaid)
    .reduce((s, r) => s + r.stackBillAmount, 0)) / 100, 'Bills paid sums only its own checked rows', JSON.stringify(b));
  const outside = rows.filter(r => r.stackBillPart !== 'other');
  ok(outside.length >= 2 && b.paid === 0, 'the mortgage and the card minimum are not Bills paid (paid 0 of 205)',
    JSON.stringify(outside.map(r => [r.id, r.stackBillPart, r.stackBillPaymentEvidence, r.stackBillPaid])));
}

// ---- 3. Every invented figures input ----
console.log('3. Every invented figures input: paid is the checked Bills rows, or withheld');
{
  let periods = 0, published = 0, withheld = 0, bad = [];
  for (const input of Snap.loadInventedInputs()) {
    const data = input.doc.data;
    let rec;
    try { rec = F.recommend(data.plan, data.meta.asOf, { ...(data.liveOverlay || {}), debts: data.debts || [] }); } catch (_) { continue; }
    for (const v of rec.payPeriodViews || []) {
      const b = v.stackSummary && v.stackSummary.bills;
      if (!b) continue;
      periods++;
      const rows = (v.bills || []).filter(r => r.stackBillPart === 'other');
      if (b.paid === null) {
        withheld++;
        if (b.paidTrust !== 'unavailable' || typeof b.paidReason !== 'string') bad.push(input.id + ' ' + v.start + ' withheld shape');
        continue;
      }
      published++;
      const sum = rows.filter(r => r.stackBillPaid).reduce((s, r) => s + cents(r.stackBillAmount), 0);
      if (cents(b.paid) !== sum) bad.push(input.id + ' ' + v.start + ' sum');
      if (rows.some(r => r.stackBillPaid !== PAID_EVIDENCE.has(r.stackBillPaymentEvidence))) bad.push(input.id + ' ' + v.start + ' flag');
      if (checkedCents(v, billsCard(v)) !== cents(b.paid)) bad.push(input.id + ' ' + v.start + ' card');
    }
  }
  // No invented figures input withholds a split today; the withheld rules are proved on hand-built periods (section 4).
  ok(periods > 50 && published > 0 && bad.length === 0,
    `on ${periods} periods (${published} published, ${withheld} withheld) paid = the card's checked rows`, bad.slice(0, 5).join('; '));
}

// ---- 4. The trust rules, on hand-built periods ----
console.log('4. Trust rules on hand-built periods');
const exposed = compile(replaceOnce(exposeForecastPageProbe(SOURCE, 'stackBillsPaid'), EXPORT, '  Forecast.__billsPaid = stackBillsPaid;\n' + EXPORT, 'expose'));
const row = (id, amount, paid, trust) => ({ id, stackBillPart: 'other', stackBillAmount: amount, stackBillPaid: paid,
  ...(trust === undefined ? {} : { stackBillAmountTrust: trust }) });
const READ = { role: 'current', coverage: { complete: true } };
const runPaid = (Forecast, rows, bills = { other: rows.filter(r => r.stackBillPart === 'other').reduce((s, r) => s + r.stackBillAmount, 0), trust: 'calculated' }, progress = READ) => {
  const b = { ...bills }; Forecast.__billsPaid({ bills: rows, budgetProgress: progress }, b); return b;
};
{
  const est = runPaid(exposed, [row('a', 30, true, 'calculated'), row('b', 20, true, 'estimated'), row('c', 50, false, 'calculated')]);
  ok(est.paid === 50 && est.paidTrust === 'estimated', 'the weakest paid row\'s trust (calculated + estimated = estimated)', JSON.stringify(est));
  const unpaidEst = runPaid(exposed, [row('a', 30, true, 'calculated'), row('b', 20, false, 'estimated')]);
  ok(unpaidEst.paid === 30 && unpaidEst.paidTrust === 'calculated', 'an unpaid row does not enter paid\'s trust', JSON.stringify(unpaidEst));
  const noWord = runPaid(exposed, [row('a', 30, true), row('b', 20, false, 'calculated')]);
  ok(noWord.paid === null && noWord.paidTrust === 'unavailable' && typeof noWord.paidReason === 'string',
    'a paid row with no trust word withholds paid (never defaulted to calculated)', JSON.stringify(noWord));
  const none = runPaid(exposed, [row('a', 30, false, 'estimated')]);
  ok(none.paid === 0 && none.paidTrust === 'calculated', 'nothing checked: a known 0, calculated', JSON.stringify(none));
  const noneEst = runPaid(exposed, [row('a', 30, false, 'estimated')], { other: 30, trust: 'estimated' });
  ok(noneEst.paid === 0 && noneEst.paidTrust === 'estimated', 'nothing checked in an estimated split: 0, estimated (never calculated)', JSON.stringify(noneEst));
  const unmarked = runPaid(exposed, [row('a', 30, false, 'calculated')], { other: 80, trust: 'calculated' });
  ok(unmarked.paid === null && unmarked.paidTrust === 'unavailable', 'marked rows short of the Bills total: withheld, never 0', JSON.stringify(unmarked));
  const split = runPaid(exposed, [], { other: null, trust: 'unavailable' });
  ok(split.paid === null && split.paidTrust === 'unavailable', 'a withheld split withholds paid', JSON.stringify(split));
  const mortgage = { id: 'mortgage', stackBillPart: 'mortgage', stackBillAmount: 1400, stackBillPaid: true, stackBillAmountTrust: 'calculated' };
  const minimum = { id: 'card', stackBillPart: 'cardMinimum', stackBillAmount: 25, stackBillPaid: true, stackBillAmountTrust: 'calculated' };
  const ticked = runPaid(exposed, [row('a', 30, true, 'calculated'), row('b', 20, false, 'calculated'), mortgage, minimum]);
  ok(ticked.other === 50 && ticked.paid === 30, 'a ticked mortgage row and a ticked card minimum stay out of Bills paid (30 of 50)', JSON.stringify(ticked));
  const noProgress = runPaid(exposed, [row('a', 30, true, 'calculated')], undefined, null);
  ok(noProgress.paid === null && noProgress.paidTrust === 'unavailable', 'no published Budget progress for the period: withheld', JSON.stringify(noProgress));
  const partialCoverage = { role: 'past', coverage: { complete: false } };
  const partial = runPaid(exposed, [row('a', 30, true, 'estimated')], undefined, partialCoverage);
  ok(partial.paid === 30 && partial.paidTrust === 'estimated', 'incomplete coverage preserves a checked amount that was already estimated', JSON.stringify(partial));
  const partialUnknown = runPaid(exposed, [row('a', 30, true)], undefined, partialCoverage);
  ok(hasWithheldPaid(partialUnknown), 'incomplete coverage still withholds a checked amount whose trust is missing', JSON.stringify(partialUnknown));
  const partialZero = runPaid(exposed, [row('a', 0, true, 'calculated'), row('b', 20, false, 'calculated')], undefined, partialCoverage);
  ok(hasWithheldPaid(partialZero), 'a checked zero cannot establish the total paid under incomplete coverage', JSON.stringify(partialZero));
  const future = runPaid(exposed, [row('a', 30, false, 'estimated')], { other: 30, trust: 'estimated' }, { role: 'future', coverage: { complete: false } });
  ok(future.paid === 0 && future.paidTrust === 'estimated', 'a later period with no evidence: 0 with the split\'s trust', JSON.stringify(future));
  const flag = runPaid(exposed, [{ ...row('a', 30, true, 'calculated'), stackBillPaid: 'yes' }]);
  ok(flag.paid === null, 'a row without a boolean paid flag withholds paid', JSON.stringify(flag));
  const h = billsCard({ start: '2026-01-01', stackSummary: { bills: { other: 150, trust: 'calculated', paid: null, paidTrust: 'unavailable' } }, bills: [] });
  ok(/—/.test(headOf(h)) && !/\$0/.test(headOf(h)) && Number(barOf(h)) === 0, 'a withheld paid prints a dash and an empty bar, never $0', headOf(h));
}

// ---- 5. Mutants ----
console.log('5. Mutants');
{
  // The filter and its sum: a part-paid row adds its posted piece, a paid row its amount.
  const PAID_FILTER = "    const paid = rows.filter(row => row.stackBillPaid || piece(row));\n"
    + "    const cents = paid.reduce((sum, row) => sum + stackCents(row.stackBillPaid ? row.stackBillAmount : row.actual), 0);";
  const allRows = compile(replaceOnce(SOURCE, PAID_FILTER,
    '    const paid = rows;\n    const cents = paid.reduce((sum, row) => sum + stackCents(row.stackBillAmount), 0);', 'all rows'));
  ok(caseResult(allRows, CASES[1][1]).b.paid === 150, 'counting every Bills row as paid is caught (none paid reads 150)');
  // An untied pending payment (CASES[2]: internet 60, payee name only) publishes evidence 'pending' and stays out of Bills paid.
  const untiedPending = caseResult(F, CASES[2][1]);
  ok(untiedPending.b.paid === 90 && untiedPending.v.bills.some(r => r.id === 'internet' && r.stackBillPaymentEvidence === 'pending' && r.stackBillPaid === false),
    'an untied pending payment stays out of Bills paid', JSON.stringify([untiedPending.b.paid, untiedPending.v.bills.filter(r => r.id === 'internet').map(r => [r.stackBillPaymentEvidence, r.stackBillPaid])]));
  const pending = compile(replaceOnce(SOURCE, "    return evidence === 'posted-equal' || evidence === 'posted-verified' || evidence === 'pending-tied' || evidence === 'sorted-pending' || evidence === 'pending-category';\n", "    return evidence === 'posted-equal' || evidence === 'posted-verified' || evidence === 'pending-tied' || evidence === 'sorted-pending' || evidence === 'pending-category' || evidence === 'pending';\n", 'pending'));
  ok(caseResult(pending, CASES[2][1]).b.paid === 150, 'counting an untied pending payment as paid is caught (it reads 150)');
  const differs = compile(replaceOnce(SOURCE, "    return evidence === 'posted-equal' || evidence === 'posted-verified' || evidence === 'pending-tied' || evidence === 'sorted-pending' || evidence === 'pending-category';\n", "    return evidence !== 'none';\n", 'differs'));
  ok(caseResult(differs, FIXED, CARDS, [], { fixed: true }).b.paid === 150, 'counting a fixed bill\'s short payment as the whole bill is caught (it reads 150)');
  const PART = "    const rows = (Array.isArray(view.bills) ? view.bills : []).filter(row => row && row.stackBillPart === 'other');";
  const anyPart = compile(replaceOnce(SOURCE, PART, "    const rows = (Array.isArray(view.bills) ? view.bills : []).filter(row => row && row.stackBillPart);", 'any part'));
  const d = fx.served({ mortgageObligation: true });
  const mv = anyPart.recommend(d.plan, d.meta.asOf, { ...d.liveOverlay, debts: d.debts }).payPeriodViews.find(p => p.timelineRole === 'current');
  ok(mv.stackSummary.bills.paid !== 0, 'counting the mortgage or a card minimum in Bills paid is caught', JSON.stringify(mv.stackSummary.bills));
  const fixed = compile(replaceOnce(replaceOnce(exposeForecastPageProbe(SOURCE, 'stackBillsPaid'), EXPORT, '  Forecast.__billsPaid = stackBillsPaid;\n' + EXPORT, 'expose'),
    "    Object.assign(bills, { paid: cents / 100, paidTrust });", "    Object.assign(bills, { paid: cents / 100, paidTrust: 'calculated' });", 'fixed trust'));
  ok(runPaid(fixed, [row('a', 30, true, 'calculated'), row('b', 20, true, 'estimated')]).paidTrust === 'calculated', 'a fixed calculated trust is caught (an estimated paid row reads calculated)');
  const NONE_TRUST = "      ? row.stackBillAmountTrust : worst, 'calculated') : bills.trust;";
  const noneCalc = compile(replaceOnce(replaceOnce(exposeForecastPageProbe(SOURCE, 'stackBillsPaid'), EXPORT, '  Forecast.__billsPaid = stackBillsPaid;\n' + EXPORT, 'expose'),
    NONE_TRUST, "      ? row.stackBillAmountTrust : worst, 'calculated') : 'calculated';", 'none calculated'));
  ok(runPaid(noneCalc, [row('a', 30, false, 'estimated')], { other: 30, trust: 'estimated' }).paidTrust === 'calculated',
    'a nothing-paid zero fixed at calculated is caught (an estimated split reads calculated)');
  const GATE = "    if (!progress || typeof progress !== 'object' || (incomplete\n        && (!progress.coverage || progress.coverage.status === 'absent' || cents === 0))) {";
  const noGate = compile(replaceOnce(SOURCE, GATE, '    if (false) {', 'no gate'));
  const ng = world(noGate, BOTH, () => null).stackSummary.bills;
  ok(!hasWithheldPaid(ng) && ng.paid === 0, 'dropping the ledger gate fails the unread assertion (no packet reads 0)', JSON.stringify(ng));
  const noCap = compile(replaceOnce(SOURCE, "    const paidTrust = incomplete ? 'estimated' : trust;", "    const paidTrust = trust;", 'no partial-coverage trust cap'));
  const uncapped = partialRead(noCap).stackSummary.bills;
  ok(!hasEstimatedPaid(uncapped) && uncapped.paid === 150 && uncapped.paidTrust === 'calculated',
    'dropping the trust cap fails the estimated assertion (the partial sum reads calculated)', JSON.stringify(uncapped));
  const gateFuture = compile(replaceOnce(SOURCE, "    const incomplete = progress?.role !== 'future' && progress?.coverage?.complete !== true;",
    "    const incomplete = progress?.coverage?.complete !== true;", 'gate future'));
  ok(world(gateFuture, BOTH, p => p, '2026-11-06').stackSummary.bills.paid === null, 'gating a later period too is caught (it reads withheld, not 0)');
  // The card checks from its own rule (every matched payment) instead of Forecast's flag.
  const ownRule = loadCards(replaceOnce(fs.readFileSync(CARDS_FILE, 'utf8'), "var exact = r.stackBillPaid === true;", "var exact = r.stackBillPaymentEvidence !== 'none';", 'card rule'));
  const r = caseResult(F, FIXED, ownRule, [], { fixed: true });
  ok(r.checkedOnCard !== cents(r.b.paid), 'a card check that is not Forecast\'s rule is caught (the checked rows no longer sum to paid)', `${r.checkedOnCard / 100} / ${r.b.paid}`);
}

console.log(failures ? `${failures} of ${checks} FAILED` : `All ${checks} Bills paid checks passed`);
process.exit(failures ? 1 : 0);
