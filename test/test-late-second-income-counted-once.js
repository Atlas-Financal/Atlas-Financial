'use strict';
/* Issue 2585: a plain second income posted four or more days late, in its own pay period and nearer its own day than the next one, counted
 * twice: once as planned on its day, once as another deposit. Through the real refresh, on an invented household.
 *
 * Hand arithmetic. Pay 2,400 every second Friday (Sep 18, Oct 2, Oct 16), second income 700 on the 21st into Bills. The Budget, 790, is all spent.
 *   Sep 18 to Oct 1: 2,400 + 700 = 3,100; hydro 110, insurance 95, gym 45, card minimums 12 + 10 + 60 = 82, Budget 790. 3,100 - 1,122 = 1,978.
 *   Oct 2 to 15: 2,400 - mortgage 1,300 - phone and internet 155 - minimums 60 - Budget 790 = 95.
 *   Oct 16 to 29: 3,100 - 45 - 82 - 790 = 2,183.
 *   A bonus of 400 and 640 for the 700: 3,440 and 2,318. Two of 400 and the 700: 3,900 and 2,778.
 *   640 comes for the 700: 2,400 + 640 = 3,040 and 1,918. 20 more: 3,120 and 1,998. A shop's refund is no income, and the 790 stays set aside.
 *   700 comes and another 700: 3,800 and 2,678. 700, come or planned, and a bonus of 400: 3,500 and 2,378.
 *   A benefit of 200 into the everyday account in its place: 2,600 and 1,978 - 700 + 200 = 1,478. If 205 comes: 2,605 and 1,483.
 *   Paid in the next period (Oct 3), it is income there: 3,100 and 95 + 700 = 795.
 * `node test/test-late-second-income-counted-once.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity, reading } = require('./lib/refresh-household/scenario');
const second = require('./fixtures/budget-income-receipts').rules[2].eventId; // the id the second earner's own rule goes by
identity.rules.push({ eventId: 'childBenefit', payeePattern: 'Invented Benefit', atlasAccountId: 'chequing-b', direction: 'credit' },
  { eventId: 'allowance', payeePattern: 'Invented Allowance', atlasAccountId: 'chequing-b', direction: 'credit' },
  { eventId: second, transactionKind: 'transfer', counterpartExternalId: 'invented-pay-account', atlasAccountId: 'chequing-a', direction: 'credit',
    settlesWhen: 'near-scheduled-amount-and-payday', amountToleranceDollars: 5, postingBusinessDays: 4, salaryReceiptPayeePatterns: ['Invented Studio'] });
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
driver.setMap(H.accountMap);
const credit = (date, dollars, payee = 'Invented Clinic', acct = 'chequing-a', more) => ({ acct, date, cents: -dollars * 100, cat: 'Payroll', payee, from: at(date, 5), ...more });
const refund = dollars => credit('2026-09-25', dollars, 'Invented Shop', 'chequing-b', { cat: 'Groceries' });
const spent = start => H.BUDGET.map(([, cat, dollars]) => ({ acct: 'chequing-b', date: start, cents: dollars * 100, cat, payee: 'Invented Shop', from: at(start, 5) }));
const benefit = (id, day = 21) => () => { const data = H.canonical(); data.plan.income[1] = { id, label: 'Invented benefit', frequency: 'monthly', day, amount: 200, confidence: 'confirmed' }; return data; };
const weekly = (date, dollars, payee = 'Invented Benefit') => credit(date, dollars, payee, 'chequing-b');
// What a reading shows: [day, period, income, Surplus]
const SEP = '2026-09-18', OCT = '2026-10-02', LAST = '2026-10-16';
const once = (day, income, surplus) => [[day, SEP, income, surplus]];
const both = (day, income, surplus) => [...once(day, income, surplus), ['2026-10-05', SEP, income, surplus], ['2026-10-05', OCT, 2400, 95]];
// Counted twice, or swallowed, before the cure.
const CURED = [
  ['4 days late', [credit('2026-09-25', 700)], both('2026-09-25', 3100, 1978)],
  ['6 days late', [credit('2026-09-27', 700)], once('2026-09-27', 3100, 1978)],
  ['6 days late and a little less than planned', [credit('2026-09-27', 640)], once('2026-09-27', 3040, 1918)],
  ['in two halves, one of them late', [credit('2026-09-22', 350), credit('2026-09-26', 350)], once('2026-09-26', 3100, 1978)],
  ['two deposits for two days, both late', [credit('2026-09-27', 700), credit('2026-10-25', 700)],
    [['2026-09-27', SEP, 3100, 1978], ['2026-10-25', LAST, 3100, 2183], ['2026-11-02', LAST, 3100, 2183]]],
  // The only step is the bonus itself.
  ['4 days late, then a bonus of 400 on Sep 28, day by day', [credit('2026-09-25', 700), credit('2026-09-28', 400)],
    [25, 26, 27, 28, 29, 30].map(day => ['2026-09-' + day, SEP, ...(day < 28 ? [3100, 1978] : [3500, 2378])])],
  ['4 days late, then another 700', [credit('2026-09-25', 700), credit('2026-09-27', 700)], both('2026-09-27', 3800, 2678)],
  // A bonus from the same payer comes first: the deposit of the planned amount is the pay.
  ['a bonus of 400, then the pay 6 days late, day by day', [credit('2026-09-25', 400), credit('2026-09-27', 700)],
    [...[25, 26, 27, 28].map(day => ['2026-09-' + day, SEP, 3500, 2378]), ['2026-10-05', SEP, 3500, 2378], ['2026-10-05', OCT, 2400, 95]]],
  ['a bonus of 400 and the late pay on one day', [credit('2026-09-27', 400), credit('2026-09-27', 700)], once('2026-09-27', 3500, 2378)],
  ['a bonus of 400 2 days after the day, then the late pay', [credit('2026-09-23', 400), credit('2026-09-27', 700)], once('2026-09-27', 3500, 2378)],
  ['a bonus of 400, then the late pay, a little less than planned', [credit('2026-09-25', 400), credit('2026-09-27', 640)], once('2026-09-27', 3440, 2318)],
  ['two bonuses of 400, then the late pay', [credit('2026-09-25', 400), credit('2026-09-26', 400), credit('2026-09-28', 700)], once('2026-09-28', 3900, 2778)],
  ['6 days late, beside 20 from an unknown payer', [credit('2026-09-25', 20, 'Invented Stranger'), credit('2026-09-27', 700)], once('2026-09-27', 3120, 1998)],
  ['6 days late, beside a refund of 20 from a shop', [refund(20), credit('2026-09-27', 700)], once('2026-09-27', 3100, 1978)],
  ['6 days late, beside a refund of 400 from a shop', [refund(400), credit('2026-09-27', 700)], once('2026-09-27', 3100, 1978)],
  ['child benefit of another amount 4 days late', [weekly('2026-09-25', 205)], both('2026-09-25', 2605, 1483), benefit('childBenefit')],
  ['another income into the everyday account 6 days late', [weekly('2026-09-27', 200, 'Invented Allowance')], once('2026-09-27', 2600, 1478), benefit('allowance')],
];
// Right before the cure, and still right.
const extra = (dollars, more) => credit('2026-09-27', dollars, 'Invented Clinic', 'chequing-a', more);
const KEPT = [
  ['on its day', [credit('2026-09-21', 700)], once('2026-09-21', 3100, 1978)],
  ['3 days late', [credit('2026-09-24', 700)], once('2026-09-24', 3100, 1978)],
  ['a bonus of 400 before the pay', [extra(400)], once('2026-09-27', 3500, 2378)],
  ['paid 3 days early, then a bonus of 400', [credit('2026-09-18', 700), extra(400)], once('2026-09-27', 3500, 2378)],
  ['paid 2 days early, then another 700', [credit('2026-09-19', 700), extra(700)], once('2026-09-27', 3800, 2678)],
  ['paid on its day into the other account, then a bonus of 400', [credit('2026-09-21', 700, 'Invented Clinic', 'chequing-b'), extra(400)], once('2026-09-27', 3500, 2378)],
  ['paid on its day into the other account, then another 700', [credit('2026-09-21', 700, 'Invented Clinic', 'chequing-b'), extra(700)], once('2026-09-27', 3800, 2678)],
  ['paid on its day under an unknown name, then a bonus of 400', [credit('2026-09-21', 700, 'Invented Stranger'), extra(400)], once('2026-09-27', 3500, 2378)],
  ['paid on its day under an unknown name, then another 700', [credit('2026-09-21', 700, 'Invented Stranger'), extra(700)], once('2026-09-27', 3800, 2678)],
  // Only the pay's own payer, by its confirmed rule, can be the late pay. A like amount from someone else, later than Forecast's own hold of
  // three days, is shown beside the 700 still planned: 3,100 + 690 = 3,790 and 2,668.
  ['690 from someone else beside the 700 still due', [credit('2026-09-27', 690, 'Invented Stranger')], once('2026-09-27', 3790, 2668)],
  ['a bonus of 400 from the payer and 690 from someone else', [credit('2026-09-25', 400), credit('2026-09-27', 690, 'Invented Stranger')], once('2026-09-27', 4190, 3068)],
  // Money tied to something else is no late pay: the 700 planned and that 700.
  ['700 tied to a recurring item', [extra(700, { raw: { recurring_id: 7001 } })], once('2026-09-27', 3800, 2678)],
  ['700 with a note that names an item', [extra(700, { notes: 'item:Invented other thing' })], once('2026-09-27', 3800, 2678)],
  ['700 with a note that names a payday', [extra(700, { notes: 'early pay for scheduled payday 2026-10-21' })], once('2026-09-27', 3800, 2678)],
  ['700 that also names the second earner\'s payer', [credit('2026-09-27', 700, 'Invented Clinic Invented Studio')], once('2026-09-27', 3800, 2678)],
  ['a benefit due the 28th, 205 paid Oct 2', [weekly('2026-10-02', 205)], [['2026-09-30', SEP, 2600, 1478], ['2026-10-02', SEP, 2600, 1478], ['2026-10-02', OCT, 2400, 95]], benefit('childBenefit', 28)],
  ['paid in the next period', [credit('2026-10-03', 700)], [['2026-10-03', OCT, 3100, 795]]],
  ['the next one 2 days early', [credit('2026-09-21', 700), credit('2026-10-19', 700)], [['2026-10-22', LAST, 3100, 2183]]],
];
// Two readings, or a rule that stops short: the figures of before the cure, not proof that they are right. By hand:
//   beside an unknown 600 or 700: 3,700 and 2,578 or 3,800 and 2,678 when it is other money; as shown when it is a part of the main pay come early.
//   900 planned and an unknown 400: 2,400 + 900 + 400 = 3,700 and 2,578, or as shown, 3,300 and 2,178.
//   an unknown 400 on the day itself, then the 700: 3,500 and 2,378 when it is other money; the page keeps the 700 planned beside the one that came.
//   a bonus of 700 while the pay is still due: 3,800 and 2,678, or as shown when it is the pay itself. Nothing in the ledger tells them apart.
//   a bonus of 400, then one of 650 while the pay is still due: 4,150 and 3,028, or as shown when the 650 is the pay, a little less than planned.
//   a bonus of 400 before the day and then the 700: 3,500 and 2,378.
const nine = () => { const data = H.canonical(); data.plan.income[1].amount = 900; return data; };
const AS_BEFORE = [
  ['late, beside an unknown 600', [credit('2026-09-25', 600, 'Invented Stranger'), credit('2026-09-27', 700)], once('2026-09-27', 3100, 1978)],
  ['late, and an unknown 600 the day after', [credit('2026-09-27', 700), credit('2026-09-28', 600, 'Invented Stranger')], once('2026-09-28', 3100, 1978)],
  ['late, beside an unknown 700', [credit('2026-09-25', 700, 'Invented Stranger'), credit('2026-09-27', 700)], once('2026-09-27', 3100, 1978)],
  ['900 late, beside an unknown 400', [credit('2026-09-25', 400, 'Invented Stranger'), credit('2026-09-27', 900)], once('2026-09-27', 3300, 2178), nine],
  ['late, and an unknown 400 on the day itself', [credit('2026-09-21', 400, 'Invented Stranger'), credit('2026-09-27', 700)], once('2026-09-27', 3800, 2678)],
  ['a bonus of 700 while the pay is still due', [credit('2026-09-25', 700)], once('2026-09-25', 3100, 1978)],
  ['a bonus of 400, then a bonus of 650 while the pay is still due', [credit('2026-09-25', 400), credit('2026-09-27', 650)], once('2026-09-27', 3450, 2328)],
  ['a bonus of 400 before the day, then the late pay', [credit('2026-09-19', 400), credit('2026-09-27', 700)], once('2026-09-27', 3800, 2678)],
];
const CASES = [...CURED, ...KEPT, ...AS_BEFORE];
// The mark of a late deposit: another income's, on a household cash account.
function packet() {
  const { transactionLooksSanitized: accepts } = require('../scripts/provider-observe');
  const row = { id: 'invented', date: '2026-09-25', amount: -700, isIncome: true, pending: false, savingsPostingEvidence: 'posted', accountRole: 'household-cash',
    atlasAccountId: 'chequing-b', unassignedPayrollPrior: '2026-09-21', unassignedSalaryStream: 'clinic' };
  assert.equal(accepts(row), true);
  assert.equal(accepts({ ...row, atlasAccountId: 'chequing-a' }), true);
  for (const wrong of [{ unassignedSalaryStream: '' }, { unassignedSalaryStream: ' ' }, { unassignedSalaryStream: 'payroll' }, { unassignedSalaryStream: 7 },
    { accountRole: 'revolving-credit', atlasAccountId: 'travelvisa' }, { accountRole: 'household-reserve', atlasAccountId: 'savings' }, { atlasAccountId: 'savings' }]) {
    assert.equal(accepts({ ...row, ...wrong }), false, 'the packet check takes ' + JSON.stringify(wrong));
  }
}
async function main() {
  await driver.ready;
  let failed = 0;
  // The first reading of a process loads modules on the way and is dropped for it.
  await driver.session().refresh(H.canonical(), H.iso(at('2026-10-05', 9)), H.snapshot(rowsFor({ rows: () => [] }), at('2026-10-05', 8)));
  for (const [name, list, want, household = H.canonical] of CASES) {
    if (process.argv[2] && !name.includes(process.argv[2])) continue;
    const s = driver.session(), got = [];
    const rows = rowsFor({ rows: () => [...list, ...spent(SEP), ...spent(OCT), ...spent(LAST)], drop: e => e.econ?.t === 'income' && e.econ.id === 'clinic' });
    let day, page;
    for (const [date, start] of want) {
      if (date !== day) {
        const { data } = await s.refresh(household(), H.iso(at(date, 12)), H.snapshot(rows, at(date, 12) - 600000));
        day = date; page = reading(data, driver.advise(data));
      }
      const period = page.period(start);
      got.push([page.kept || page.blank || date, start, period?.income, period?.surplus]);
    }
    const right = JSON.stringify(got) === JSON.stringify(want);
    if (!right) failed++;
    console.log(`  ${right ? 'PASS' : 'FAIL'}  ${name}${right ? '' : '\n    got  ' + JSON.stringify(got) + '\n    want ' + JSON.stringify(want)}`);
  }
  packet();
  assert.equal(failed, 0, failed + ' cases failed');
  console.log('ok: a late second income counts once in its own pay period');
}
main().then(() => { driver.close(); process.exit(0); }, error => { console.error(error.message); process.exit(1); });
