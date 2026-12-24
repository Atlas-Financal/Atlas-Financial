'use strict';
/* Opt-in bounded late posting window for bill identity rules
 * (adopted bills blueprint #787 6595179923: "explicit identity windows;
 * #827 stays at two days"; acceptance scenario 6.7, spec clarified by the
 * lead to declare the window explicitly).
 *
 * A rule naming postingDateRule 'due-or-up-to-two-days-after' matches a
 * payment posted on the due date or up to two days after it. It never
 * matches an earlier payment and never three days late. A rule with no
 * postingDateRule stays same-day, and the committed production identity
 * rules are untouched. One payment never settles two occurrences.
 *
 * Path: invented raw Lunch Money payload -> scripts/live-plan.js
 * fromObservation (provider-observe observe) -> liveOverlay
 * currentPeriodActuals.representedActuals, the list Forecast reads to mark
 * an occurrence PAID. Every expected value below is written by hand from the
 * rule above; nothing here calls the matcher to compute an expectation.
 * Invented numbers only.
 *
 * `node test/test-bill-late-posting-window.js`
 */
const fs = require('fs');
const path = require('path');
const H = require('./acceptance/harness.js');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? ' — ' + detail : ''}`);
};

const WINDOW = { postingDateRule: 'due-or-up-to-two-days-after' };
const HYDRO = { id: 'hydro', label: 'Invented hydro', amount: 90, frequency: 'monthly', day: 12,
  confidence: 'confirmed', payee: 'Invented hydro' };
const windowed = extra => ({ ...HYDRO, rule: { ...WINDOW }, ...(extra || {}) });

function world(bills, txs, asOf) {
  const w = H.baseWorld(asOf);
  w.bills = bills;
  // D24: a recurring bill's debit settles only with an earlier own occurrence (or a note or link), so every world
  // carries last month's posted payment as setup unless the world already has one. hydro() below leaves that setup occurrence out.
  w.transactions = txs.some(tx => tx.date === '2026-09-12') ? txs : [pay('2026-09-12'), ...txs];
  return w;
}
const pay = (date, amount = 90, payee = 'Invented hydro') =>
  H.lm({ date, amount, category: 'Utilities', account: 'chequing-a', payee });
function represented(w) {
  const r = H.observe(w);
  if (r.error) throw r.error;
  return (r.packet && r.packet.representedActuals) || [];
}
const keyOf = list => list.map(x => `${x.id}@${x.date}<-${x.postedOn || x.date}`).sort();
const hydro = list => list.filter(x => x.id === 'hydro' && x.date !== '2026-09-12');

console.log('Opt-in window: due date to two days after');
for (const [posted, expected, label] of [
  ['2026-10-12', ['hydro@2026-10-12<-2026-10-12'], 'paid on the due date settles it (control)'],
  ['2026-10-13', ['hydro@2026-10-12<-2026-10-13'], 'one day late settles the Oct 12 occurrence'],
  ['2026-10-14', ['hydro@2026-10-12<-2026-10-14'], 'two days late settles the Oct 12 occurrence'],
]) {
  const got = keyOf(hydro(represented(world([windowed()], [pay(posted)]))));
  ok(JSON.stringify(got) === JSON.stringify(expected), label, JSON.stringify(got));
}
{
  // As-of Oct 15 so the three-days-late posting is inside coverage.
  const got = hydro(represented(world([windowed()], [pay('2026-10-15')], '2026-10-15')));
  ok(got.length === 0, 'three days late does not settle the occurrence', JSON.stringify(got));
}
{
  // D12: a payment posting a day or two off its date is ordinary; Rule 3 is
  // +-2 days. The late-only window cannot narrow the +-2 allowance, so a debit one day early settles; three days late still does not.
  const got = keyOf(hydro(represented(world([windowed()], [pay('2026-10-11')]))));
  ok(JSON.stringify(got) === JSON.stringify(['hydro@2026-10-12<-2026-10-11']), 'one day early settles (Rule 3: one or two days early or late)', JSON.stringify(got));
}

console.log('No window declared: same-day only (unchanged default)');
{
  const got = keyOf(hydro(represented(world([{ ...HYDRO }], [pay('2026-10-12')]))));
  ok(JSON.stringify(got) === JSON.stringify(['hydro@2026-10-12<-2026-10-12']),
    'positive control: a same-day payment settles without a window', JSON.stringify(got));
}
for (const posted of ['2026-10-13', '2026-10-14']) {
  // Dec 16 / D12: one or two days late is routine for a bill with its own payment history, with or without a declared window.
  const got = keyOf(hydro(represented(world([{ ...HYDRO }], [pay(posted)]))));
  ok(JSON.stringify(got) === JSON.stringify([`hydro@2026-10-12<-${posted}`]), `a rule without a window settles from ${posted} (Rule 3: +-2 days)`, JSON.stringify(got));
}
{
  // Oct 12, 2026 is a Monday: the explicit weekend rule allows the due date only.
  const bill = { ...HYDRO, rule: { postingDateRule: 'same-day-or-weekend-next-business-day' } };
  // Dec 16 / D12: the +-2 day allowance applies on top of the configured window, so weekday +1 settles.
  const got = keyOf(hydro(represented(world([bill], [pay('2026-10-13')]))));
  ok(JSON.stringify(got) === JSON.stringify(['hydro@2026-10-12<-2026-10-13']), 'an explicit weekend rule still gets the Rule 3 +-2 days (weekday +1 settles)', JSON.stringify(got));
}

console.log('Committed production identity rules are untouched');
{
  const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'docs', 'connectivity',
    'transaction-identity.json'), 'utf8'));
  const rules = doc.rules || doc;
  ok(Array.isArray(rules) && rules.length > 0, 'positive control: production identity rules load', rules.length);
  const users = rules.filter(r => r && r.postingDateRule === WINDOW.postingDateRule).map(r => r.eventId);
  ok(users.length === 0, 'no production rule opts into the new window', JSON.stringify(users));
  const prime = rules.find(r => r && r.eventId === 'amazon-prime');
  ok(prime && !prime.postingDateRule, 'amazon-prime keeps its same-day identity (no postingDateRule)',
    prime && String(prime.postingDateRule));
}

console.log('One payment settles at most one occurrence');
{
  // Two windowed bills from the same payee due Oct 12 and Oct 13. A single
  // payment on Oct 14 is inside both windows: it is ambiguous and settles neither.
  const water = { id: 'water', label: 'Invented water', amount: 90, frequency: 'once', date: '2026-10-13',
    confidence: 'confirmed', payee: 'Invented hydro', rule: { ...WINDOW } };
  const got = represented(world([windowed(), water], [pay('2026-10-14')]))
    .filter(x => x.id === 'hydro' || x.id === 'water');
  ok(got.length === 0, 'a payment inside two bills\' windows settles neither', JSON.stringify(got));
}
{
  // Two same-payee payments, Oct 12 and Oct 14, are both candidates for the
  // one windowed Oct 12 occurrence. No nearest-match tie-break: it is not
  // settled (stays to confirm), and never settled twice.
  const got = hydro(represented(world([windowed()], [pay('2026-10-12'), pay('2026-10-14')])));
  ok(got.length === 0, 'two candidate payments for one occurrence: ambiguous, not settled twice', JSON.stringify(got));
}

console.log('A tied pending debit inside the window counts as paid, once (OD-089)');
const F = require('../public/forecast.js');
function billRow(w, id = 'hydro') {
  const r = H.observe(w);
  if (r.error) throw r.error;
  const rec = F.recommend(r.plan, w.asOf, { currentPeriodActuals: r.packet });
  const rows = ((rec.defaultView && rec.defaultView.calendarPeriods) || []).flatMap(p => p.bills || []);
  return rows.find(b => b.id === id && b.date === '2026-10-12') || null;
}
const pendingPay = (date, extra) => H.lm({ date, amount: 90, category: 'Utilities', account: 'chequing-a',
  payee: 'Invented hydro', pending: true, ...(extra || {}) });
for (const date of ['2026-10-12', '2026-10-13', '2026-10-14']) {
  // A pending debit inside the window, tied by the bill's own history.
  const w = world([windowed()], [pendingPay(date)]);
  const got = hydro(represented(w));
  ok(got.length === 1 && got[0].actual === 90, `a tied pending debit on ${date} is credited to Oct 12 once, at 90`, JSON.stringify(got));
  const row = billRow(w);
  ok(row && row.status === 'PAID' && row.actual === 90 && row.remaining === 0 && !row.paymentPending,
    `a tied pending debit on ${date}: the bill row is paid, with no pending mark`,
    row && `${row.status}/${row.actual}/${row.remaining}/${row.paymentPending}`);
}
{
  // A day early settles a posted debit (above), so it settles a pending one.
  const w = world([windowed()], [pendingPay('2026-10-11')]);
  const got = hydro(represented(w));
  const row = billRow(w);
  ok(got.length === 1 && got[0].actual === 90 && row && row.status === 'PAID', 'a tied pending debit one day early is paid once, at 90', JSON.stringify(got));
}
{
  // The window still bounds it: three days late settles neither a posted debit (above) nor a pending one.
  const w = world([windowed()], [pendingPay('2026-10-15')], '2026-10-15');
  const got = hydro(represented(w));
  const row = billRow(w);
  ok(got.length === 0 && row && row.status !== 'PAID', 'a pending debit three days late pays nothing', JSON.stringify(got));
}
{
  // Positive control: the same window with a posted debit on +1 is Paid.
  const row = billRow(world([windowed()], [pay('2026-10-13')]));
  ok(row && row.status === 'PAID', 'positive control: a posted +1 debit makes the published row Paid', row && row.status);
}

console.log('Pending replacement: no inheritance under the window (Systems Review #918)');
// Same Lunch Money id: the pending row and its posted replacement share id.
const sameId = (pendingDate, postedDate) => [
  pendingPay(pendingDate, { id: 880001 }),
  H.lm({ id: 880001, date: postedDate, amount: 90, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro' }),
];
// Directed Plaid link: the posted row names the pending row's Plaid id.
const plaidLink = (pendingDate, postedDate) => [
  pendingPay(pendingDate, { id: 880011, raw: { plaid_metadata: { transaction_id: 'plaid-inv-pending' } } }),
  H.lm({ id: 880012, date: postedDate, amount: 90, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro',
    raw: { plaid_metadata: { transaction_id: 'plaid-inv-posted', pending_transaction_id: 'plaid-inv-pending' } } }),
];
for (const [form, build] of [['same provider id', sameId], ['directed Plaid link', plaidLink]]) {
  for (const pendingDate of ['2026-10-13', '2026-10-14']) {
    // Posted on Oct 16 (+4): outside due..due+2 however the pending row was dated.
    const w = world([windowed()], build(pendingDate, '2026-10-16'), '2026-10-16');
    const got = hydro(represented(w));
    ok(got.length === 0, `${form}: pending ${pendingDate} posted 2026-10-16 does not settle Oct 12`, JSON.stringify(got));
    const row = billRow(w);
    ok(row && row.status !== 'PAID', `${form}: pending ${pendingDate} posted 2026-10-16: the bill row is not Paid`,
      row && row.status);
  }
  // Positive control: pending +1, posted +2 is inside the window and settles once.
  const w = world([windowed()], build('2026-10-13', '2026-10-14'), '2026-10-16');
  const got = keyOf(hydro(represented(w)));
  ok(JSON.stringify(got) === JSON.stringify(['hydro@2026-10-12<-2026-10-14']),
    `positive control, ${form}: pending 2026-10-13 posted 2026-10-14 settles Oct 12 once`, JSON.stringify(got));
}
console.log('Only a posted, finite, positive in-window debit settles (Systems Review #918, lead rescope)');
// Linked survivors that are not a debit: a credit, or a zero amount. Built
// with a free survivor amount so both link forms can be exercised.
const sameIdAmt = (pendingDate, postedDate, amount) => [
  pendingPay(pendingDate, { id: 880101 }),
  H.lm({ id: 880101, date: postedDate, amount, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro' }),
];
const plaidAmt = (pendingDate, postedDate, amount) => [
  pendingPay(pendingDate, { id: 880111, raw: { plaid_metadata: { transaction_id: 'plaid-inv-pending-2' } } }),
  H.lm({ id: 880112, date: postedDate, amount, category: 'Utilities', account: 'chequing-a', payee: 'Invented hydro',
    raw: { plaid_metadata: { transaction_id: 'plaid-inv-posted-2', pending_transaction_id: 'plaid-inv-pending-2' } } }),
];
for (const [form, build] of [['same provider id', sameIdAmt], ['directed Plaid link', plaidAmt]]) {
  for (const [kind, amount] of [['credit', -90], ['zero', 0]]) {
    const w = world([windowed()], build('2026-10-13', '2026-10-14', amount), '2026-10-16');
    const got = hydro(represented(w));
    ok(got.length === 0, `${form}: pending +1 replaced by a posted +2 ${kind} does not settle`, JSON.stringify(got));
    const row = billRow(w);
    ok(row && row.status !== 'PAID', `${form}: pending +1 replaced by a posted +2 ${kind}: the bill row is not Paid`,
      row && row.status);
  }
  // A replaced pending debit still settles, through its own posted in-window row.
  const w = world([windowed()], build('2026-10-13', '2026-10-14', 90), '2026-10-16');
  const got = hydro(represented(w));
  ok(got.length === 1 && got[0].date === '2026-10-12' && got[0].postedOn === '2026-10-14',
    `${form}: a replaced pending debit settles Oct 12 once through its posted +2 row`, JSON.stringify(got));
  const row = billRow(w);
  ok(row && row.status === 'PAID', `${form}: replaced pending debit, posted +2: the bill row is Paid`, row && row.status);
}
for (const [kind, amount] of [['credit', -90], ['zero', 0]]) {
  // A directly posted non-debit never settles, even when the rule names no direction.
  const bill = { ...HYDRO, rule: { ...WINDOW, direction: null } };
  const got = hydro(represented(world([bill], [pay('2026-10-13', amount)])));
  ok(got.length === 0, `a directly posted +1 ${kind} does not settle, even with no rule direction`, JSON.stringify(got));
}
{
  const bill = { ...HYDRO, rule: { ...WINDOW, direction: null } };
  const got = keyOf(hydro(represented(world([bill], [pay('2026-10-13')]))));
  ok(JSON.stringify(got) === JSON.stringify(['hydro@2026-10-12<-2026-10-13']),
    'positive control: a directly posted +1 debit settles with no rule direction', JSON.stringify(got));
}

{
  // Default rule (no window): the incumbent inherited-pending path is unchanged.
  // LANE-F F7: an inherited pending debit of a recurring bill needs what its posted debit needs, qualifying payment history,
  // so last month's posted payment is in the world (before the pending row, so the replacement reading is unchanged).
  const w = world([{ ...HYDRO }], [pay('2026-09-12')].concat(sameId('2026-10-12', '2026-10-16')), '2026-10-16');
  const got = keyOf(hydro(represented(w)));
  ok(JSON.stringify(got) === JSON.stringify(['hydro@2026-10-12<-2026-10-16']),
    'legacy control: without the window, a same-day pending replaced later still inherits as before', JSON.stringify(got));
}

console.log('Opposite world: the same payment with no history, no note and no link leaves the bill unsettled');
{
  // D24/D37, RULED D125 Q1: payee, amount, account and timing alone never tie a payment to a bill.
  // Hand: nothing is represented and the Oct 12 hydro row stays unsettled with its whole 90 still owed, for every date the
  // window or the +-2 day allowance would otherwise accept, with or without a declared window.
  const bare = (bills, txs, asOf) => { const w = H.baseWorld(asOf); w.bills = bills; w.transactions = txs; return w; };
  for (const [label, bill] of [['windowed', windowed()], ['no window', { ...HYDRO }]]) {
    for (const posted of ['2026-10-11', '2026-10-12', '2026-10-13', '2026-10-14']) {
      const w = bare([bill], [pay(posted)]);
      const got = hydro(represented(w));
      ok(got.length === 0, `${label}: a bare payee-and-amount debit on ${posted} is not represented`, JSON.stringify(got));
      const row = billRow(w);
      ok(row && row.status !== 'PAID' && row.settlement !== 'represented' && row.remaining === 90,
        `${label}: a bare debit on ${posted} leaves the Oct 12 row unsettled with 90 remaining`, row && `${row.status}/${row.settlement}/${row.remaining}`);
    }
  }
}

if (failures) {
  console.log(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nAll bill late-window checks passed.');
