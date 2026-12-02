'use strict';
/* Paid-with-excess bill state (acceptance scenario 6.5; adopted bills
 * blueprint #787 6595179923: "Paid / partial / excess state — new
 * Forecast.billPaymentState"; integer cents, zero tolerance).
 *
 * A bill settled by a payment larger than its planned amount stays Paid
 * with remaining 0, and the paid cents above plan are published once as
 * `excess` (calculated) on the bill row, printed on the Budget bill row and
 * in the bill detail. Exact and missing payments publish no excess. The
 * settled status, the remaining amount and the period totals do not change.
 * An occurrence inside the dated opening cash has no payment evidence, so it
 * reads "in opening" and publishes no excess.
 *
 * Paths:
 *   1. Forecast.billPaymentState on hand-written cents;
 *   2. invented raw Lunch Money payload -> scripts/live-plan.js
 *      fromObservation -> Forecast.recommend defaultView.calendarPeriods,
 *      the rows the Budget page prints;
 *   3. the Budget printers (plan.js budgetBillPresentation, bill-detail.js).
 * Every expected value is written by hand. Invented numbers only.
 *
 * `node test/test-bill-payment-excess.js`
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('node:assert/strict');
const test = require('node:test');
const F = require('../public/forecast.js');
const H = require('./acceptance/harness.js');
const { stackBillAmounts } = require('./lib/stack-bill-amounts');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

console.log('Forecast.billPaymentState (integer cents)');
for (const [planned, paid, want, label] of [
  [90, 100, { state: 'paid-excess', excessCents: 1000 }, '100 on a 90 bill: excess 10.00'],
  [90, 90, { state: 'paid-exact', excessCents: 0 }, '90 on a 90 bill: no excess'],
  [90.1, 90.11, { state: 'paid-excess', excessCents: 1 }, 'one cent over is an excess (zero tolerance)'],
  [100, 40, { state: 'underpaid', excessCents: 0 }, '40 on a 100 bill: no excess, not exact'],
  [-90, -100, { state: 'paid-excess', excessCents: 1000 }, 'signed inputs are read as magnitudes'],
  [90, null, { state: 'unknown', excessCents: null }, 'a missing paid amount is unknown, not zero'],
  [null, 100, { state: 'unknown', excessCents: null }, 'a missing planned amount is unknown'],
  [90, 100.005, { state: 'unknown', excessCents: null }, 'a non-cent amount is unknown'],
]) {
  const got = F.billPaymentState(planned, paid);
  ok(got.state === want.state && got.excessCents === want.excessCents, label, JSON.stringify(got));
}

function rowsFor(bill, txs, shape) {
  const w = H.baseWorld();
  w.bills = [bill];
  w.transactions = txs;
  if (shape) shape(w);
  const r = H.observe(w);
  if (r.error) throw r.error;
  const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet });
  const periods = (rec.defaultView && rec.defaultView.calendarPeriods) || [];
  const current = periods.find(p => p.start <= w.asOf && p.end >= w.asOf) || periods[0];
  return { w, period: current, row: (current.bills || []).find(b => b.id === bill.id) };
}
const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12,
  confidence: 'confirmed', payee: 'Invented hydro' };
const pay = (amount, extra = {}) => H.lm({ date: '2026-10-12', amount, category: 'Utilities', account: 'chequing-a',
  payee: 'Invented hydro', ...extra });

test('Stack publishes the posted payment separately from the excess over its plan', async () => {
  for (const [paid, confidence, excess, trust, printed] of [
    [100, 'confirmed', 10, 'calculated', '$100'],
    [100, 'estimated', 10, 'estimated', '$100'],
    [90.01, 'confirmed', 0.01, 'calculated', '$90'],
  ]) {
    const { w } = rowsFor({ ...HYDRO, confidence, rule: { settlesWhen: 'amount-at-least' } }, [pay(paid)]);
    const x = await stackBillAmounts(w, '2026-10-09', HYDRO.id, '2026-10-12');
    assert.deepEqual([x.bill.planned, x.bill.actual, x.bill.excess, x.bill.excessTrust], [90, paid, excess, trust],
      'the excess is only the difference and inherits the plan confidence');
    assert.deepEqual([x.history.amount, x.history.amountBasis, x.history.trust], [paid, 'posted-actual', 'calculated'],
      'the history carries the actual posted cents');
    assert.deepEqual([x.cardAmount, x.sheetAmount], [printed, printed], 'both surfaces show the posting once');
    // 6.5 still protects the Paid verdict and visible excess on classic.
  }
});

test('an exact payment and an explicitly verified overpayment count once at the posted amount', async () => {
  for (const [paid, extra, excess] of [[90, {}, undefined], [100, { notes: 'bill verified' }, 10]]) {
    const { w } = rowsFor({ ...HYDRO, rule: { settlesWhen: 'amount-at-least' } }, [pay(paid, extra)]);
    const x = await stackBillAmounts(w, '2026-10-09', HYDRO.id, '2026-10-12');
    assert.deepEqual([x.bill.actual, x.bill.excess, x.totals.paid, x.cardPaid, x.sheetPaid],
      [paid, excess, paid, true, true], 'the confirmed occurrence counts at its paid amount');
    if (excess === undefined) assert.doesNotMatch(x.disclosure, /excess|over planned/i,
      'an exact payment has no excess qualifier on the row or sheet');
  }
});

console.log('Published bill rows');
{
  const { period, row } = rowsFor({ ...HYDRO, rule: { settlesWhen: 'amount-at-least' } }, [pay(100)]);
  ok(row && row.status === 'PAID', '100 on a 90 bill is PAID', row && row.status);
  ok(row && row.remaining === 0, 'remaining is 0', row && row.remaining);
  ok(row && row.actual === 100 && row.planned === 90, 'actual 100 and planned 90 unchanged', row && `${row.actual}/${row.planned}`);
  ok(row && row.excess === 10 && row.excessTrust === 'calculated', 'excess 10.00 is published as calculated',
    row && `${row.excess} ${row.excessTrust}`);
  ok(period && period.paidBills === 100, 'paid bills total still counts the 100 that left (unchanged)', period && period.paidBills);
}
{
  // An estimated planned amount makes the excess estimated, never calculated.
  const { row } = rowsFor({ ...HYDRO, confidence: 'estimated', rule: { settlesWhen: 'amount-at-least' } }, [pay(100)]);
  ok(row && row.excess === 10 && row.excessTrust === 'estimated', 'an estimated bill\'s excess is tagged estimated',
    row && `${row.excess} ${row.excessTrust}`);
}
for (const [label, conf] of [['explicit unknown', { confidence: 'unknown' }], ['null', { confidence: null }],
  ['omitted', { confidence: undefined }]]) {
  // An unestablished planned amount publishes no excess figure at all: the
  // posted payment proves what was paid, not the plan it is compared with.
  const bill = { ...HYDRO, ...conf, rule: { settlesWhen: 'amount-at-least' } };
  if (conf.confidence === undefined) delete bill.confidence;
  const { row } = rowsFor(bill, [pay(100)]);
  ok(row && row.status === 'PAID' && row.actual === 100 && row.remaining === 0,
    `${label} planned confidence: still PAID, actual 100, remaining 0`, row && `${row.status} ${row.actual} ${row.remaining}`);
  ok(row && !('excess' in row) && !('excessTrust' in row), `${label} planned confidence publishes no excess`,
    JSON.stringify(row && { excess: row.excess, excessTrust: row.excessTrust }));
}
{
  // A schedule-trusted settlement saw no payment, so it publishes no excess.
  const { row } = rowsFor({ ...HYDRO, rule: { settlesWhen: 'schedule-trust-on-due' } }, []);
  ok(row && row.status === 'PAID' && row.settlementBasis === 'schedule-trust-on-due' && !('excess' in row),
    'a schedule-trusted Paid row publishes no excess', JSON.stringify(row && { s: row.status, b: row.settlementBasis, e: row.excess }));
}
{
  const { row } = rowsFor({ ...HYDRO }, [pay(90)]);
  ok(row && row.status === 'PAID' && !('excess' in row), 'an exact payment publishes no excess', JSON.stringify(row && row.excess));
}
{
  const { row } = rowsFor({ ...HYDRO }, []);
  ok(row && row.status !== 'PAID' && !('excess' in row), 'an unpaid bill publishes no excess', row && row.status);
}

{
  // An occurrence inside the dated opening cash (due the 11th, opening cut the
  // 12th, no payment row) has no payment evidence. It reads "in opening",
  // never PAID, and publishes no excess or actual (PR #920 review).
  const OPENING = '2026-10-12';
  const dated = w => {
    w.productionOpened = true;
    w.canonicalAsOf = OPENING;
    w.planPatch = plan => {
      const { priorAsOf, ...kept } = plan.opening || {};
      plan.opening = { ...kept, asOf: OPENING, representedEvents: [] };
      for (const row of plan.startingCash.breakdown) row.evidenceDate = OPENING;
    };
    const sav = w.accounts.find(a => a.id === 'savings' && !a.held);
    if (sav) { sav.reserve = false; sav.role = 'household-cash'; }
    w.transactions = [H.lm({ date: '2026-10-09', amount: -1400, category: 'Payroll', account: 'chequing-a',
      payee: 'Invented employer' })].concat(w.transactions);
  };
  const { row } = rowsFor({ ...HYDRO, day: 11, rule: { settlesWhen: 'amount-at-least' } }, [], dated);
  ok(row && row.status === 'in opening' && row.settlement === 'opening',
    'inside-opening occurrence reads "in opening", not PAID', row && `${row.status}|${row.settlement}`);
  ok(row && row.actual === null && row.remaining === 90, 'inside-opening: no actual, remaining 90',
    row && `${row.actual}/${row.remaining}`);
  ok(row && !('excess' in row) && !('excessTrust' in row), 'inside-opening publishes no excess',
    JSON.stringify(row && { excess: row.excess, excessTrust: row.excessTrust }));
  // Control: the same world with the bill due the 13th (after the opening) is not inside it.
  const after = rowsFor({ ...HYDRO, day: 13, rule: { settlesWhen: 'amount-at-least' } }, [], dated).row;
  ok(after && after.settlement !== 'opening' && after.status !== 'in opening',
    'control: due after the opening is not inside it', after && `${after.status}|${after.settlement}`);
}

console.log('Budget printers');
{
  const src = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
  // Lift the real printer declarations by name out of app.js and plan.js.
  const lift = (text, name) => {
    const re = new RegExp(`^(?:const ${name} = |function ${name}\\()`, 'm');
    const m = re.exec(text);
    if (!m) throw new Error(`printer ${name} not found`);
    const end = text.indexOf('\n\n', m.index);
    const next = text.slice(m.index).search(/\n(?:function |const |\/\/)/);
    return text.slice(m.index, m.index + Math.min(next > 0 ? next : Infinity, end > 0 ? end - m.index : Infinity));
  };
  const app = src('app.js'), plan = require('./lib/plan-source').withBoot(src('plan.js'));
  const ctx = { console, Intl, Number, Math, String, Object, Array, JSON, Date, RegExp };
  vm.createContext(ctx);
  vm.runInContext([lift(app, 'escapeHtml'), lift(app, 'money2'), lift(app, 'fmtDateLong'), lift(plan, 'isValidIsoCalendarDate'),
    lift(plan, 'budgetBrowseKnown'), lift(plan, 'budgetBrowseEscape'), lift(plan, 'budgetBrowseMoney'),
    lift(plan, 'budgetBillPresentation'), lift(plan, 'budgetBillDisplayLabel'), lift(plan, 'budgetBillBrowseRowHtml'),
    'this.present = budgetBillPresentation; this.rowHtml = budgetBillBrowseRowHtml;'].join('\n'), ctx);
  const text = html => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

  // The actual Bills row printer, fed the row Forecast published.
  const confirmed = rowsFor({ ...HYDRO, rule: { settlesWhen: 'amount-at-least' } }, [pay(100)]).row;
  const confirmedText = text(ctx.rowHtml(confirmed));
  ok(/Paid · \$10\.00 over planned/.test(confirmedText) && !/estimated|≈/.test(confirmedText),
    'confirmed plan: the Bills row reads "Paid · $10.00 over planned", unqualified', confirmedText);
  const estimated = rowsFor({ ...HYDRO, confidence: 'estimated', rule: { settlesWhen: 'amount-at-least' } }, [pay(100)]).row;
  const estimatedText = text(ctx.rowHtml(estimated));
  ok(/Paid · \$10\.00 over planned/.test(estimatedText) && !/estimated|≈/.test(estimatedText),
    'estimated plan: the Bills row prints the same excess', estimatedText);
  const unknown = rowsFor({ ...HYDRO, confidence: 'unknown', rule: { settlesWhen: 'amount-at-least' } }, [pay(100)]).row;
  const unknownText = text(ctx.rowHtml(unknown));
  ok(/Paid/.test(unknownText) && !/over planned/.test(unknownText),
    'unknown plan: the Bills row prints Paid with no excess figure', unknownText);
  const forged = ctx.present({ status: 'PAID', settlement: 'represented', excess: 10, excessTrust: 'unknown' });
  ok(forged.label === 'Paid' && !forged.qualifier, 'a row excess without calculated/estimated trust prints nothing', JSON.stringify(forged));
  const untagged = ctx.present({ status: 'PAID', settlement: 'represented', excess: 10 });
  ok(!untagged.qualifier, 'a row excess with no trust tag prints nothing', JSON.stringify(untagged));
  const trusted = ctx.present({ status: 'PAID', settlement: 'represented', settlementBasis: 'schedule-trust-on-due',
    excess: 10, excessTrust: 'calculated' });
  ok(trusted.label === 'Settled by schedule' && trusted.qualifier === 'Payment not observed',
    'a schedule-trusted row prints the not-seen marker, never an excess', JSON.stringify(trusted));

  const detailCtx = { console, Intl, Number, Math, String, Object, Array, JSON };
  detailCtx.window = detailCtx; detailCtx.self = detailCtx;
  vm.createContext(detailCtx);
  vm.runInContext(src('bill-detail.js'), detailCtx);
  const BD = detailCtx.BillDetail;
  ok(BD && typeof BD.html === 'function', 'positive control: BillDetail.html loaded');
  const html = BD.html({ id: 'hydro', label: 'Invented hydro', status: 'PAID', settlement: 'represented',
    date: '2026-10-12', planned: 90, actual: 100, remaining: 0, excess: 10, excessTrust: 'calculated' }, {}, {});
  ok(/Paid over planned<\/dt><dd>\$10\.00 excess<\/dd>/.test(html), 'the bill detail discloses the 10.00 excess');
  const est = BD.html({ id: 'hydro', label: 'Invented hydro', status: 'PAID', settlement: 'represented',
    date: '2026-10-12', planned: 90, actual: 100, remaining: 0, excess: 10, excessTrust: 'estimated' }, {}, {});
  ok(/Paid over planned<\/dt><dd>\$10\.00 excess<\/dd>/.test(est) && est === html, 'both excess trust states print identically');
  const unknownDetail = BD.html({ id: 'hydro', label: 'Invented hydro', status: 'PAID', settlement: 'represented',
    date: '2026-10-12', planned: 90, actual: 100, remaining: 0, excess: 10, excessTrust: 'unknown' }, {}, {});
  ok(!/over planned/.test(unknownDetail), 'the bill detail prints no excess without calculated/estimated trust');
  const plain = BD.html({ id: 'hydro', label: 'Invented hydro', status: 'PAID', settlement: 'represented',
    date: '2026-10-12', planned: 90, actual: 90, remaining: 0 }, {}, {});
  ok(!/over planned/.test(plain) && /Planned<\/dt>/.test(plain), 'no excess line without a published excess');
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nAll bill payment excess checks passed.');
