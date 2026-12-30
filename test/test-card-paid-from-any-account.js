'use strict';
/* A payment to a card from an own account that is neither household cash nor savings, with the card named by its note, is paid back like any
 * other (2026-12-29): Travel 300 of 500 from Bills and 80 from the other account read "$380 / $500", on the row, in the drawer, whose list
 * holds both, and in the heading. A page figure alone: Surplus, its terms, the bills and what is held for the card are the same with and
 * without it, in the running period and in the finished one.
 *
 * The real refresh and the real page, in an invented household (test/lib/refresh-household). `node test/test-card-paid-from-any-account.js` */
const assert = require('node:assert/strict');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const { loadStackPage } = require('./lib/budget-page-harness');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
H.ACCT.other = 3001;
H.OPEN.other = 900;
driver.setMap({ ...H.accountMap, mappings: [...H.accountMap.mappings, { providerAccountId: '3001', atlasRole: 'household-external', externalId: '7654321' }] });
const P = '2026-09-18';

const row = (acct, date, cents, payee, notes, more) => ({ acct, date, cents, payee, notes, cat: 'Transfer', from: at(date, 9), ...more });
const paid = (acct, date, cents, note) => [row(acct, date, cents, 'QZ' + (cents / 100 + 100) + ' TFR-TO C/C', note), row('travelvisa', date, -cents, 'PAYMENT - THANK YOU')];
const base = () => [row('travelvisa', '2026-09-21', 50000, 'Invented Grocer', null, { cat: 'Groceries' }), ...paid('chequing-a', '2026-09-22', 30000, 'card payment: Travel Visa')];

async function read(more, days) {
  const session = driver.session(), rows = rowsFor({ rows: () => [...base(), ...more] }), out = {};
  for (const day of ['2026-09-20', ...days]) {
    const { data } = await session.refresh(H.canonical(), H.iso(at(day, 12)), H.snapshot(rows, at(day, 12) - 600000), 'ok', false);
    if (!days.includes(day)) continue; // the first reading of a session only starts it
    assert.equal(data.liveOverlay.applied, true);
    const page = await loadStackPage({ data, periods: [] });
    page.selectPeriod(P);
    const view = page.context().recommendation.payPeriodViews.find(v => v.start === P);
    const plain = html => html.replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const sheet = page.sandbox.StackSheet.html(page.context(), 'card:travelvisa'), credit = page.blockHtml('credit');
    const item = label => plain((sheet.match(new RegExp('<dt>' + label + '</dt>(<dd.*?</dd>)')) || ['', ''])[1]);
    const { credit: ignored, ...summary } = view.stackSummary;
    out[day] = { row: plain(credit.split('card:travelvisa"')[1].split('stack-credit-fig')[1].split('</button>')[0]).replace(/^.*?>/, '').trim(),
      head: plain(credit.split('data-stack-credit-total>')[1].split('</span><span class="stack-credit-go"')[0]), paidBack: item('Paid back'), owing: item('Still owing'),
      sent: [...sheet.matchAll(/Payment sent<\/span><span[^>]*>([^<]*)</g)].map(m => m[1]),
      rest: JSON.stringify([summary, view.bills, view.householdBudget, view.predictedEndingBalanceTerms, view.balanceAfterDeductions, view.stackSummary.credit.lines.map(l => [l.id, l.deduction, l.minimumRemainder, l.stillToPayBack])]) };
  }
  return out;
}

(async () => {
  await driver.ready;
  const days = ['2026-09-26', '2026-10-05'], noted = 'card payment: Travel Visa';
  const without = await read([], days), other = paid('other', '2026-09-23', 8000, noted), all = await read(other, days);
  for (const day of days) {
    const spent = day === days[0] ? '$500' : '$0'; // a finished period has no reading of what was bought
    assert.deepEqual([without[day].row, without[day].paidBack, without[day].sent], ['$300 / ' + spent, '$300', ['+$300']], day);
    assert.deepEqual([all[day].row, all[day].paidBack, all[day].sent], ['$380 / ' + spent, '$380', ['+$80', '+$300']], day);
    const paidOf = head => Number(head.split(' / ')[0].replace(/[$,]/g, ''));
    assert.equal(paidOf(all[day].head), paidOf(without[day].head) + 80, day + ': the heading');
    assert.equal(all[day].rest, without[day].rest, day + ': nothing Surplus, a bill or a hold reads has moved');
  }
  assert.deepEqual([without[days[0]].owing, all[days[0]].owing], ['$200', '$120']);
  console.log('PASS paid back from any own account');
  // No note, or one that names the card by its amount only: not on the card. A return beside it: unknown which one, so neither.
  for (const more of [paid('other', '2026-09-23', 8000, null), paid('other', '2026-09-23', 8000, noted + ' (by amount)'),
    [...other, row('other', '2026-09-24', -8000, 'QZ181 TFR-FR C/C', noted)]]) {
    assert.equal((await read(more, [days[0]]))[days[0]].row, '$300 / $500');
  }
  console.log('PASS nothing without a sure note');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => driver.close());
