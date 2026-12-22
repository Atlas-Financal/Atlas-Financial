'use strict';
/* RP-BILLS re-point (2026-12-19): owner Rule 2 (a name alone never settles a bill) and Rule 3.3 (unsorted items sit
 * in Other spending; Surplus may be low, never high) supersede the D3 off-date hold below. A payee-only debit is held
 * To confirm only as the occurrence's name-only payment: one clean debit ON the due date, no rival within two days,
 * at most the plan. Off the due date it is household spending in Other. Under rule 3.7 (one Budget pot,
 * max(budgeted, spent)) Other spending inside the 400 pot does not lower Balance After Deductions.
 *
 * #962 D3 (superseded where marked): a bill payment a day or two off its due date is not household
 * spending.
 *
 * A debit carrying a bill's full identity except its date is a probable
 * payment of that bill. These conditions must all hold:
 *   - explicit payee identity;
 *   - the rule's own mapped account;
 *   - debit direction;
 *   - a posted debit (pending cash keeps its incumbent path);
 *   - a household cash account;
 *   - within 3 days of exactly one scheduled occurrence, capped below half of
 *     the bill's own interval.
 *
 * Such a debit is held out of Household / Other and named on the bill as a
 * to-confirm candidate. It never settles the bill: date and amount never
 * identify, so the bill stays To confirm and reserved. Same-day matching (the
 * default) and every rule are unchanged.
 *
 * Path: invented raw Lunch Money payload -> scripts/live-plan.js
 * fromObservation -> the packet transaction flag, Forecast's classification of
 * that transaction, and Forecast.recommend's current-period Other spending and
 * bill rows. Every expected value is hand-written. Invented numbers only.
 *
 * `node test/test-bill-near-due-not-household.js`
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const F = require('../public/forecast.js');
const H = require('./acceptance/harness.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12,
  confidence: 'confirmed', payee: 'Invented hydro' };
const NET = { id: 'net', label: 'Invented internet', amount: 60, frequency: 'monthly', day: 11,
  confidence: 'confirmed', payee: 'Invented net co' };
const payroll = () => H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a',
  payee: 'Invented employer' });
const debit = (date, amount, payee, category = 'Utilities', account = 'chequing-a') =>
  H.lm({ date, amount, category, account, payee });

function run(bills, txs, asOf, planPatch) {
  const w = H.baseWorld(asOf);
  w.bills = bills;
  if (planPatch) w.planPatch = planPatch;
  w.transactions = [payroll()].concat(txs);
  const r = H.observe(w);
  if (r.error) throw r.error;
  const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet });
  const periods = (rec.defaultView && rec.defaultView.calendarPeriods) || [];
  const current = periods.find(p => p.start <= w.asOf && p.end >= w.asOf) || periods[0];
  const other = ((current && current.householdBudget) || []).find(row => row && row.otherSpending) || null;
  // Packet transactions carry no payee text: find the invented debit by its
  // own date and amount, which each case makes unique.
  const byPayee = new Map(txs.map(t => [t.payee, t]));
  const txOf = payee => {
    const raw = byPayee.get(payee);
    if (!raw) return null;
    return (r.packet.transactions || []).find(t => t.date === raw.date
      && Math.abs(Number(t.amount)) === Math.abs(Number(raw.amount))) || null;
  };
  return { packet: r.packet, plan: r.plan, periods, period: current, other, txOf,
    bill: id => ((current && current.bills) || []).find(b => b.id === id) || null,
    classify: tx => F.classifyCurrentPeriodTransaction(tx, r.plan, { packet: r.packet, currentPeriodActuals: r.packet }) };
}
const otherSpent = res => (res.other && typeof res.other.spent === 'number') ? res.other.spent : 0;
const candidateOf = (res, payee) => { const t = res.txOf(payee); return t && t.nearDueBillCandidate || null; };

console.log('#962 D3 repro: hydro paid 2 days early, internet paid 2 days late (stock LM categories)');
{
  const res = run([{ ...HYDRO }, { ...NET }], [debit('2026-10-10', 90, 'Invented hydro', 'Utilities'),
    debit('2026-10-13', 60, 'Invented net co', 'Internet')]);
  // RP-BILLS owner Rule 2 (a name alone never settles a bill) + Rule 3.3 (unsorted items sit in Other spending;
  // Surplus may be low, never high): a payee-only debit off its due date is not held on the bill; it is Other spending.
  ok(candidateOf(res, 'Invented hydro') === null,
    'hydro Oct 10 (-2 days, payee only) is not held on its Oct 12 occurrence', JSON.stringify(candidateOf(res, 'Invented hydro')));
  ok(candidateOf(res, 'Invented net co') === null,
    'internet Oct 13 (+2 days, payee only) is not held on its Oct 11 occurrence', JSON.stringify(candidateOf(res, 'Invented net co')));
  const cls = res.classify(res.txOf('Invented hydro'));
  ok(cls.householdSpending === true && cls.kind === 'unclassified' && cls.reason === 'unmapped-label',
    'the off-date payee-only debit is household spending', JSON.stringify({ hs: cls.householdSpending, reason: cls.reason }));
  // Hand: Other = 90 + 60 = 150. Rule 3.7: pot = max(400, 150) = 400, so BAD = 1,400 - 400 - 90 - 60 = 850
  // (both bills stay reserved; Surplus low, never high).
  ok(otherSpent(res) === 150, 'Other spending holds both payments (90 + 60 = 150)', String(otherSpent(res)));
  const bad = res.period && res.period.balanceAfterDeductions;
  ok(bad === 850, 'Balance After Deductions 1,400 - 400 pot - 90 - 60 = 850 (rule 3.7)', String(bad));
  for (const id of ['hydro', 'net']) {
    const b = res.bill(id);
    ok(b && b.status === 'still due' && b.settlement === 'unverified' && b.remaining === (id === 'hydro' ? 90 : 60),
      `${id} stays To confirm and fully reserved (nothing settles)`, b && `${b.status}/${b.settlement}/${b.remaining}`);
  }
  ok(!(res.packet.representedActuals || []).some(a => a.id === 'hydro' || a.id === 'net'),
    'no represented actual is created for either bill');
}

console.log('Window bounds (monthly bill due Oct 12)');
// RP-BILLS Rule 2 + 3.3: only the due date itself holds a lone payee-only debit (name-only payment); any offset is Other.
for (const [date, held, label] of [
  ['2026-10-12', true, 'the due date holds the lone payee-only debit as a name-only payment'],
  ['2026-10-11', false, '1 day early is not held (Rule 2)'],
  ['2026-10-13', false, '1 day late is not held (Rule 2)'],
  ['2026-10-15', false, '3 days late is not held (Rule 2)'],
  ['2026-10-08', false, '4 days early is not held'],
  ['2026-10-16', false, '4 days late stays Other'],
]) {
  const res = run([{ ...HYDRO }], [debit(date, 90, 'Invented hydro')], date > '2026-10-14' ? date : undefined);
  const c = candidateOf(res, 'Invented hydro');
  ok(held ? (c && c.id === 'hydro' && c.date === '2026-10-12') : c === null, label, JSON.stringify(c));
  // Oct 8 sits in the previous pay period, so only in-period cases check Other.
  if (date >= '2026-10-09') {
    ok(held ? otherSpent(res) === 0 : otherSpent(res) === 90, `${label}: Other spending ${held ? 0 : 90}`, String(otherSpent(res)));
  }
}

console.log('Identity is required: payee, mapped account, debit');
{
  const res = run([{ ...HYDRO }], [debit('2026-10-10', 90, 'Invented florist')]);
  ok(candidateOf(res, 'Invented florist') === null && otherSpent(res) === 90,
    'another payee near the due date stays Other', String(otherSpent(res)));
}
{
  const res = run([{ ...HYDRO }], [debit('2026-10-10', 90, 'Invented hydro', 'Utilities', 'chequing-b')]);
  ok(candidateOf(res, 'Invented hydro') === null, 'the right payee on another account is not held',
    JSON.stringify(candidateOf(res, 'Invented hydro')));
}
{
  const res = run([{ ...HYDRO }], [H.lm({ date: '2026-10-10', amount: -90, category: 'Utilities', account: 'chequing-a',
    payee: 'Invented hydro' })]);
  ok(candidateOf(res, 'Invented hydro') === null, 'a credit from the bill payee is not held',
    JSON.stringify(candidateOf(res, 'Invented hydro')));
}

// Lead ruling 2026-11-19: a lone pending identity debit near the due date is
// now held To confirm on the bill, marked pendingDebit (proved end to end by
// test/test-lone-pending-bill-payment-once.js).
console.log('A lone pending identity debit is held, marked pending');
{
  const res = run([{ ...HYDRO }], [H.lm({ date: '2026-10-13', amount: 90, category: 'Utilities', account: 'chequing-a',
    payee: 'Invented hydro', pending: true })]);
  const c = candidateOf(res, 'Invented hydro');
  ok(c && c.id === 'hydro' && c.date === '2026-10-12' && c.pendingDebit === true,
    'a lone pending identity debit near the due date is held on the bill, marked pendingDebit', JSON.stringify(c));
}

console.log('Same-day matching is unchanged');
{
  const res = run([{ ...HYDRO }], [debit('2026-10-12', 90, 'Invented hydro')]);
  const b = res.bill('hydro');
  // RP-BILLS Rule 2: the same-day payee-only debit does not settle; it is the occurrence's name-only payment (held To
  // confirm, counted once: Other 0, bill reserved 90).
  ok(b && b.status === 'still due' && b.remaining === 90
    && JSON.stringify(candidateOf(res, 'Invented hydro')) === JSON.stringify({ id: 'hydro', date: '2026-10-12', offsetDays: 0, nameOnlyPayment: true })
    && otherSpent(res) === 0,
    'a same-day payee-only payment does not settle Paid; it is held as the name-only payment (Rule 2)',
    b && `${b.status}/${b.remaining}/${JSON.stringify(candidateOf(res, 'Invented hydro'))}/${otherSpent(res)}`);
}

console.log('Second-charge edge');
{
  // The occurrence is already settled by its own same-day payment: a second
  // charge from the payee two days later is ordinary spending, not hidden.
  const res = run([{ ...HYDRO }], [debit('2026-10-12', 90, 'Invented hydro'),
    H.lm({ date: '2026-10-14', amount: 25, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro' })]);
  // RP-BILLS Rule 2: the same-day 90 has a rival (the 25) within two days, so it is not even held; both are Other.
  // Hand: Other = 90 + 25 = 115; the bill stays still due with 90 reserved.
  const b = res.bill('hydro');
  ok(b && b.status === 'still due' && b.remaining === 90, 'the bill is not Paid by a payee-only payment (Rule 2)', b && `${b.status}/${b.remaining}`);
  ok(otherSpent(res) === 115, 'the second charge stays visible in Other (90 + 25 = 115)', String(otherSpent(res)));
}
{
  // Two charges near an unsettled occurrence. The held charges stand in for
  // the bill's 90 reserve, so together they may not exceed it (finish-line
  // audit finding 2): the 90 is held and the 25 beyond the reserve stays
  // visible in Other. Before, both were held and the 25 was counted nowhere.
  const res = run([{ ...HYDRO }], [debit('2026-10-10', 90, 'Invented hydro'),
    H.lm({ date: '2026-10-13', amount: 25, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro' })]);
  const held = (res.packet.transactions || []).filter(t => t.nearDueBillCandidate
    && t.nearDueBillCandidate.id === 'hydro').map(t => t.amount).sort((a, b) => a - b);
  // RP-BILLS owner Rule 2 (a name alone never settles a bill) + Rule 3.3 (unsorted items sit in Other spending;
  // Surplus may be low, never high): a payee-only debit off its due date is not held on the bill; it is Other spending.
  ok(JSON.stringify(held) === JSON.stringify([]), 'neither off-date charge is held (Rule 2)', JSON.stringify(held));
  ok(otherSpent(res) === 115, 'both charges stay in Other (90 + 25 = 115)', String(otherSpent(res)));
  const b = res.bill('hydro');
  ok(b && b.status === 'still due' && b.remaining === 90, 'the bill stays To confirm with 90 reserved', b && `${b.status}/${b.remaining}`);
}

{
  // The plan opening already names the Oct 12 occurrence as represented (no
  // matched payment in this observation). A $25 same-payee debit on Oct 13
  // stays visible in Other; it is not hidden behind a Paid bill (Codex
  // finding on a1a3ed6).
  const res = run([{ ...HYDRO }], [H.lm({ date: '2026-10-13', amount: 25, category: 'Utilities', account: 'chequing-a',
    payee: 'Invented hydro' })], undefined, plan => {
    plan.opening.representedEvents = [{ id: 'hydro', date: '2026-10-12' }];
  });
  const b = res.bill('hydro');
  ok(b && b.status === 'PAID', 'positive control: the opening-represented bill is Paid', b && b.status);
  ok(candidateOf(res, 'Invented hydro') === null && otherSpent(res) === 25,
    'a charge near an opening-represented occurrence stays in Other', `${JSON.stringify(candidateOf(res, 'Invented hydro'))} ${otherSpent(res)}`);
}
{
  // Due Oct 8, before the opening boundary (priorAsOf Oct 9): the recurring
  // occurrence is already inside the opening cash and prints Paid. A same-
  // payee debit on Oct 10 is not held for it.
  const res = run([{ ...HYDRO, day: 8 }], [H.lm({ date: '2026-10-10', amount: 25, category: 'Utilities',
    account: 'chequing-a', payee: 'Invented hydro' })]);
  ok(candidateOf(res, 'Invented hydro') === null && otherSpent(res) === 25,
    'a charge near an occurrence inside the opening stays in Other', `${JSON.stringify(candidateOf(res, 'Invented hydro'))} ${otherSpent(res)}`);
}

console.log('Short-cycle cap: a bill never claims its neighbour');
{
  // Biweekly from Fri Oct 9: occurrences Oct 9 and Oct 23. Oct 12 is +3 from
  // Oct 9 and is held for it; Oct 20 is -3 from Oct 23 and is held for that;
  // Oct 16 is 7 days from both and is claimed by neither.
  const bi = { id: 'gym', label: 'Invented gym', amount: 20, frequency: 'biweekly', anchor: '2026-10-09',
    confidence: 'confirmed', payee: 'Invented gym' };
  const a = run([bi], [debit('2026-10-12', 20, 'Invented gym', 'Fitness')]);
  // RP-BILLS owner Rule 2 (a name alone never settles a bill) + Rule 3.3 (unsorted items sit in Other spending;
  // Surplus may be low, never high): a payee-only debit off its due date is not held on the bill; it is Other spending.
  ok(candidateOf(a, 'Invented gym') === null && otherSpent(a) === 20,
    'Oct 12 (+3) is not held for the Oct 9 occurrence; it is 20 Other (Rule 2)', `${JSON.stringify(candidateOf(a, 'Invented gym'))} ${otherSpent(a)}`);
  const b = run([bi], [debit('2026-10-20', 20, 'Invented gym', 'Fitness')], '2026-10-21');
  ok(candidateOf(b, 'Invented gym') === null && otherSpent(b) === 20,
    'Oct 20 (-3) is held for neither occurrence; it is 20 Other (Rule 2)', `${JSON.stringify(candidateOf(b, 'Invented gym'))} ${otherSpent(b)}`);
  const c = run([bi], [debit('2026-10-16', 20, 'Invented gym', 'Fitness')], '2026-10-17');
  ok(candidateOf(c, 'Invented gym') === null, 'Oct 16, a week from both, is claimed by neither',
    JSON.stringify(candidateOf(c, 'Invented gym')));
}
{
  // An every-4-days cadence (interval 4) caps the reach at 1 day.
  const short = { id: 'bin', label: 'Invented bin', amount: 5, frequency: 'once', date: '2026-10-12',
    confidence: 'confirmed', payee: 'Invented bin co' };
  const short2 = { ...short, id: 'bin', date: '2026-10-16' };
  // Two once rows sharing one id model a 4-day cadence for the cap check.
  const at1 = run([short, short2], [debit('2026-10-13', 5, 'Invented bin co', 'Fees')]);
  // RP-BILLS Rule 2: 1 day off is not held (Other 5).
  ok(candidateOf(at1, 'Invented bin co') === null && otherSpent(at1) === 5,
    'interval 4: 1 day off is not held; it is 5 Other (Rule 2)', `${JSON.stringify(candidateOf(at1, 'Invented bin co'))} ${otherSpent(at1)}`);
  const at2 = run([short, short2], [debit('2026-10-14', 5, 'Invented bin co', 'Fees')]);
  ok(candidateOf(at2, 'Invented bin co') === null, 'interval 4: 2 days off (the midpoint) is never claimed',
    JSON.stringify(candidateOf(at2, 'Invented bin co')));
}

console.log('The bill detail names the held debit as a to-confirm candidate');
{
  const ctx = { console, Intl, Number, Math, String, Object, Array, JSON, Date, Forecast: F };
  ctx.window = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'bill-detail.js'), 'utf8'), ctx);
  // RP-BILLS Rule 2: only a due-date debit is held now, so the held debit is the lone Oct 12 payment (name-only).
  const res = run([{ ...HYDRO }], [debit('2026-10-12', 90, 'Invented hydro', 'Utilities')]);
  const asOf = res.packet.observationAsOf;
  const data = { meta: { asOf }, plan: res.plan, liveOverlay: { applied: true, effectiveAsOf: asOf,
    observedAsOf: asOf, currentPeriodActuals: res.packet } };
  data.plan.opening = { ...(data.plan.opening || {}), asOf };
  const bill = { id: 'hydro', label: 'Invented hydro', status: 'still due', settlement: 'unverified',
    date: '2026-10-12', planned: 90, remaining: 90 };
  const html = ctx.BillDetail.html(bill, data, {});
  ok(/data-bill-payment-candidate>Possible payment — to confirm/.test(html) && /2026-10-12/.test(html),
    'the detail shows "Possible payment — to confirm" with the debit date');
  ok(!/data-bill-other-spending/.test(html) && !/Review in Lunch Money/.test(html),
    'a held debit carries no Other spending pointer');
  const stale = JSON.parse(JSON.stringify(data));
  stale.liveOverlay.observedAsOf = '2026-10-13';
  ok(!/Possible payment/.test(ctx.BillDetail.html(bill, stale, {})), 'a stale overlay names no candidate');
  const paid = ctx.BillDetail.html({ ...bill, status: 'PAID', settlement: 'represented', remaining: 0 }, data, {});
  ok(!/Possible payment/.test(paid), 'a Paid bill shows no candidate block');
  // Without Forecast nothing is called a possible payment (fail closed).
  const bare = { console, Intl, Number, Math, String, Object, Array, JSON, Date };
  bare.window = bare; bare.self = bare;
  vm.createContext(bare);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'bill-detail.js'), 'utf8'), bare);
  const bareHtml = bare.BillDetail.html(bill, data, {});
  ok(!/Possible payment/.test(bareHtml) && /Review in Lunch Money/.test(bareHtml),
    'without Forecast the debit is never called a possible payment');
}

console.log('Across a payday the debit stays household spending in its own period (#965 review 6717183500)');
{
  // Pay periods Oct 9-22 and Oct 23-Nov 5 (biweekly from the Oct 9 payroll).
  const bad = res => res.period && res.period.balanceAfterDeductions;
  const otherPeriodBill = (res, id, date) => {
    const p = (res.periods || []).find(x => x.start <= date && x.end >= date);
    return p && (p.bills || []).find(b => b.id === id && b.date === date) || null;
  };
  // Reviewer's case: debit Oct 20, occurrence due Oct 23 (next period).
  const early = { ...HYDRO, day: 23 };
  const held = run([early], [debit('2026-10-20', 90, 'Invented hydro')], '2026-10-21');
  const control = run([early], [debit('2026-10-20', 90, 'Invented other payee')], '2026-10-21');
  // RP-BILLS owner Rule 2 (a name alone never settles a bill) + Rule 3.3 (unsorted items sit in Other spending;
  // Surplus may be low, never high): a payee-only debit off its due date is not held on the bill; it is Other spending.
  ok(candidateOf(held, 'Invented hydro') === null,
    'the observer names no occurrence for the Oct 20 payee-only debit (Rule 2)', JSON.stringify(candidateOf(held, 'Invented hydro')));
  const cls = held.classify(held.txOf('Invented hydro'));
  ok(cls.householdSpending === true && cls.kind === 'unclassified' && cls.reason === 'unmapped-label',
    'the Oct 20 debit is household spending (occurrence is in the next period)', JSON.stringify({ hs: cls.householdSpending, reason: cls.reason }));
  ok(otherSpent(held) === 90, 'Oct 9-22 Other spending deducts the 90', String(otherSpent(held)));
  ok(otherSpent(control) === 90, 'control: the same debit from a non-bill payee is 90 Other spending', String(otherSpent(control)));
  ok(typeof bad(held) === 'number' && bad(held) === bad(control),
    'Oct 9-22 Balance After Deductions equals the non-bill control (not overstated by 90)', `${bad(held)} vs ${bad(control)}`);
  const next = otherPeriodBill(held, 'hydro', '2026-10-23');
  ok(next && next.status === 'still due' && next.remaining === 90, 'the Oct 23 occurrence stays unpaid and reserved',
    next && `${next.status}/${next.remaining}`);

  // Mirror: occurrence due Oct 21 (earlier period), debit Oct 23 (this period).
  const late = { ...HYDRO, day: 21 };
  const heldLate = run([late], [debit('2026-10-23', 90, 'Invented hydro')], '2026-10-24');
  const controlLate = run([late], [debit('2026-10-23', 90, 'Invented other payee')], '2026-10-24');
  ok(candidateOf(heldLate, 'Invented hydro') === null,
    'the observer names no occurrence for the Oct 23 payee-only debit (Rule 2)', JSON.stringify(candidateOf(heldLate, 'Invented hydro')));
  const clsLate = heldLate.classify(heldLate.txOf('Invented hydro'));
  ok(clsLate.householdSpending === true && clsLate.kind === 'unclassified' && clsLate.reason === 'unmapped-label',
    'the Oct 23 debit is household spending (occurrence is in the earlier period)', JSON.stringify({ hs: clsLate.householdSpending, reason: clsLate.reason }));
  ok(otherSpent(heldLate) === 90 && otherSpent(controlLate) === 90, 'Oct 23-Nov 5 Other spending deducts the 90, as the control',
    `${otherSpent(heldLate)} / ${otherSpent(controlLate)}`);
  ok(typeof bad(heldLate) === 'number' && bad(heldLate) === bad(controlLate),
    'Oct 23-Nov 5 Balance After Deductions equals the non-bill control', `${bad(heldLate)} vs ${bad(controlLate)}`);
  const prior = otherPeriodBill(heldLate, 'hydro', '2026-10-21');
  ok(!prior || prior.status !== 'PAID', 'the Oct 21 occurrence is not marked Paid by the cross-period debit',
    prior && prior.status);

  // In-period: debit Oct 20, occurrence Oct 22, both in Oct 9-22.
  // RP-BILLS owner Rule 2 (a name alone never settles a bill) + Rule 3.3 (unsorted items sit in Other spending;
  // Surplus may be low, never high): a payee-only debit off its due date is not held on the bill; it is Other spending.
  const inPeriod = run([{ ...HYDRO, day: 22 }], [debit('2026-10-20', 90, 'Invented hydro')], '2026-10-21');
  const clsIn = inPeriod.classify(inPeriod.txOf('Invented hydro'));
  ok(clsIn.householdSpending === true && clsIn.kind === 'unclassified' && clsIn.reason === 'unmapped-label' && otherSpent(inPeriod) === 90,
    'in-period: the -2 day payee-only debit is 90 Other spending (Rule 2)', JSON.stringify({ hs: clsIn.householdSpending, other: otherSpent(inPeriod) }));
  const inBill = inPeriod.bill('hydro');
  ok(inBill && inBill.status === 'still due' && inBill.remaining === 90, 'in-period: the occurrence stays reserved, not Paid',
    inBill && `${inBill.status}/${inBill.remaining}`);
}

console.log('The bill detail never claims a counted debit is kept out of household spending');
{
  const ctx = { console, Intl, Number, Math, String, Object, Array, JSON, Date, Forecast: F };
  ctx.window = ctx; ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'bill-detail.js'), 'utf8'), ctx);
  const detail = (res, bill) => {
    const asOf = res.packet.observationAsOf;
    const plan = { ...res.plan, opening: { ...(res.plan.opening || {}), asOf } };
    const data = { meta: { asOf }, plan, liveOverlay: { applied: true, effectiveAsOf: asOf,
      observedAsOf: asOf, currentPeriodActuals: res.packet } };
    return ctx.BillDetail.html({ id: bill.id, label: bill.label, status: 'still due', settlement: 'unverified',
      date: bill.date, planned: 90, remaining: 90 }, data, {});
  };
  // Cross-period: the Oct 20 debit is household spending in Oct 9-22.
  const cross = run([{ ...HYDRO, day: 23 }], [debit('2026-10-20', 90, 'Invented hydro')], '2026-10-21');
  const crossCls = cross.classify(cross.txOf('Invented hydro'));
  const crossHtml = detail(cross, { id: 'hydro', label: 'Invented hydro', date: '2026-10-23' });
  // #965 follow-up (Grok Bot, rule 17): the counted debit shows its ledger
  // category and points only to Lunch Money. It is never a possible payment.
  ok(crossCls.householdSpending === true && !/data-bill-payment-candidate/.test(crossHtml)
    && !/Possible payment/.test(crossHtml) && !/kept out of household spending/i.test(crossHtml),
  'cross-period: the counted debit is not called a possible payment',
  JSON.stringify({ hs: crossCls.householdSpending, block: /data-bill-payment-candidate/.test(crossHtml) }));
  const otherBlock = (crossHtml.match(/<ul class="bill-detail-payments" data-bill-other-spending>[\s\S]*?<\/ul>/) || [''])[0];
  // RP-BILLS Rule 2: the payee-only debit is not tied to this bill at all (no candidate), so the bill detail lists it
  // nowhere; it is counted once, in Other spending.
  ok(otherBlock === '', 'cross-period: the bill detail lists no Other spending block for an untied debit (Rule 2)', otherBlock);
  ok((crossHtml.match(/2026-10-20/g) || []).length === 0, 'cross-period: the untied debit is not listed on the bill (Rule 2)');
  const uncat = run([{ ...HYDRO, day: 23 }], [debit('2026-10-20', 90, 'Invented hydro', '')], '2026-10-21');
  const uncatHtml = detail(uncat, { id: 'hydro', label: 'Invented hydro', date: '2026-10-23' });
  // RP-BILLS Rule 2: uncategorised or not, the untied debit is not named on the bill (it is Other spending).
  ok(!candidateOf(uncat, 'Invented hydro') && !/data-bill-other-spending/.test(uncatHtml) && otherSpent(uncat) === 90,
    'cross-period, no ledger category: not named on the bill; 90 Other (Rule 2)', String(!!candidateOf(uncat, 'Invented hydro')));
  // A named cross-period candidate can still reach the detail renderer without qualifying as a hold.
  const namedDetail = (res, categoryLabel, offsetDays) => {
    const packet = { ...res.packet, transactions: res.packet.transactions.map(tx =>
      tx.id === res.txOf('Invented hydro').id ? { ...tx, categoryLabel,
        nearDueBillCandidate: { id: 'hydro', date: '2026-10-23', offsetDays } } : tx) };
    return detail({ ...res, packet }, { id: 'hydro', label: 'Invented hydro', date: '2026-10-23' });
  };
  // D139: a named candidate is a tied payment, and up to three days off it is held on the bill, also across a payday.
  const near = namedDetail(cross, 'Utilities', -3);
  ok(near.includes('data-bill-payment-candidate') && !near.includes('data-bill-other-spending') && near.includes('2026-10-20'),
    'a named debit three days before the due date is held on the bill across the payday, not listed as Other spending', near);
  // Four days off is not held: it is Other spending, listed with its category.
  const cross4 = run([{ ...HYDRO, day: 23 }], [debit('2026-10-19', 90, 'Invented hydro')], '2026-10-21');
  const uncat4 = run([{ ...HYDRO, day: 23 }], [debit('2026-10-19', 90, 'Invented hydro', '')], '2026-10-21');
  for (const [res, category, label] of [[cross4, 'Utilities', 'Utilities'], [uncat4, '', 'Uncategorised']]) {
    const html = namedDetail(res, category, -4);
    ok(html.includes('data-bill-other-spending') && !html.includes('data-bill-payment-candidate')
      && html.includes('<dt>Category</dt><dd>' + label + '</dd>'),
    'a named cross-period debit prints its exact Other spending category: ' + label, html);
  }
  // Merchant identity (D3 follow-up): the in-period hold is kept by H1's
  // label rule, so the debit is held on the bill, not counted twice. The
  // block still makes no kept-out claim; its wording holds in every case.
  // RP-BILLS Rule 2: only a due-date lone debit is held now, so the merchant case pays on Oct 22 itself.
  const h1 = run([{ ...HYDRO, day: 22 }], [debit('2026-10-22', 90, 'Invented hydro')], '2026-10-22');
  const h1Tx = { ...h1.txOf('Invented hydro'), confirmedGrocery: true };
  const h1Cls = h1.classify(h1Tx);
  const h1Packet = { ...h1.packet, transactions: h1.packet.transactions.map(t => t === h1.txOf('Invented hydro') ? h1Tx : t) };
  const h1Html = detail({ ...h1, packet: h1Packet }, { id: 'hydro', label: 'Invented hydro', date: '2026-10-22' });
  ok(h1Cls.householdSpending === false && h1Cls.reason === 'near-due-bill-unconfirmed'
    && /data-bill-payment-candidate/.test(h1Html) && !/kept out of household spending/i.test(h1Html),
  'merchant identity: the in-period debit is held on the bill and listed without a kept-out claim',
  JSON.stringify({ hs: h1Cls.householdSpending, reason: h1Cls.reason }));
  ok(/does not settle this bill, which stays reserved/.test(h1Html), 'the block states only what holds in every case');
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nAll near-due bill payment checks passed.');
