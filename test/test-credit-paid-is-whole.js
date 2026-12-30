'use strict';
/* What a card was paid back is the whole amount, never a part of it (2026-12-30). Travel, 740 bought: 300 from Savings, 230 from Bills and 85
 * from an own account outside the household cash read "$615 / $740". On the next morning, with the card's own feed a day late, the row, the
 * head and the sheet said 85, beside a list of all three payments; without the 85 they said 0. The payments are read on the paying side, so
 * a late card takes nothing from them. The figure is always the sum of the payments the sheet lists. A payment that came back is off once.
 * A page figure alone: Surplus, the bills and what is held for the card are the same as without the late feed.
 *
 * The real refresh and the real page, in an invented household (test/lib/refresh-household). `node test/test-credit-paid-is-whole.js` */
const assert = require('node:assert/strict');
const path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const { loadStackPage } = require('./lib/budget-page-harness');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
H.ACCT.other = 3001;
H.OPEN.other = 900;
driver.setMap({ ...H.accountMap, mappings: [...H.accountMap.mappings, { providerAccountId: '3001', atlasRole: 'household-external', externalId: '7654321' }] });
const P = '2026-09-18', NEXT = '2026-10-02', NOTE = 'card payment: Travel Visa';

const row = (acct, date, dollars, payee, notes = null, more) => ({ acct, date, cents: dollars * 100, payee, notes, cat: 'Transfer', from: at(date, 7), ...more });
const card = (date, dollars, payee, more) => row('travelvisa', date, dollars, payee, null, more);
const BOUGHT = [card('2026-09-19', 500, 'Invented Grocer', { cat: 'Groceries' }), card('2026-09-27', 240, 'Invented Grocer', { cat: 'Groceries' })];
const SAVINGS = [row('savings', P, 300, 'QZ400 TFR-TO C/C', NOTE), card(P, -300, 'PAYMENT - THANK YOU')];
const bills = (date = '2026-09-29', dollars = 230) => row('chequing-a', date, dollars, 'QZ330 TFR-TO C/C', NOTE);
const other = (date = '2026-09-29', dollars = 85) => row('other', date, dollars, 'QZ185 TFR-TO C/C', NOTE);
const billsBack = (date, dollars = 230) => row('chequing-a', date, -dollars, 'Returned transfer to card', NOTE);
const ALL = [...BOUGHT, ...SAVINGS, bills(), other()];

const EVENING = ['2026-09-29', 12, 'fresh'], LATE = ['2026-09-30', 8, 'late'], SILENT = ['2026-09-30', 8, 'silent'], FRESH = ['2026-09-30', 18, 'fresh'];
// name, rows, what each reading shows: [reading, paid by hand, the payments listed, period]
const CASES = [
  ['a late feed, and fresh again', ALL, [[EVENING, 615, [85, 230, 300]], [LATE, 615, [85, 230, 300]], [['2026-10-01', 8, 'late'], 615, [85, 230, 300]],
    [['2026-10-01', 18, 'fresh'], 615, [85, 230, 300]]]],
  ['the same without the outside payment', [...BOUGHT, ...SAVINGS, bills()], [[EVENING, 530, [230, 300]], [LATE, 530, [230, 300]], [FRESH, 530, [230, 300]]]],
  ['300 and 85, nothing late', [...BOUGHT, ...SAVINGS, other()], [[EVENING, 385, [85, 300]]]],
  ['a payment on the late day itself', [...BOUGHT, ...SAVINGS, bills('2026-09-30'), other()], [[EVENING, 385, [85, 300]], [LATE, 615, [85, 230, 300]], [FRESH, 615, [85, 230, 300]]]],
  // The card gives nothing at all: its purchases are yesterday's, the payments today's.
  ['a silent card, the outside payment that day', [...BOUGHT, ...SAVINGS, bills(), other('2026-09-30')], [[EVENING, 530, [230, 300]], [SILENT, 615, [85, 230, 300]], [FRESH, 615, [85, 230, 300]]]],
  ['a silent card, the outside payment sent back that day', [...ALL, row('other', '2026-09-30', -85, 'QZ186 TFR-FR C/C', NOTE)], [[EVENING, 615, [85, 230, 300]], [SILENT, 530, [230, 300]], [FRESH, 530, [230, 300]]]],
  // Payday with a late feed: the new period has its own payments, the finished one keeps its three. Nothing is bought yet.
  ['payday with a late feed', [...ALL, bills(NEXT, 60), other(NEXT, 40)], [[EVENING, 615, [85, 230, 300]], [[NEXT, 8, 'late'], 615, [85, 230, 300]], [[NEXT, 8, 'late'], 100, [40, 60], NEXT],
    [['2026-10-03', 18, 'fresh'], 100, [40, 60], NEXT]]],
  // Out and back: 300 + 230 - 230 + 85 = 385.
  ['the 230 came back on the late day', [...ALL, billsBack('2026-09-30')], [[EVENING, 615, [85, 230, 300]], [LATE, 385, [85, 300]], [FRESH, 385, [85, 300]]]],
  ['the 230 came back, on both sides', [...BOUGHT, ...SAVINGS, bills('2026-09-22'), card('2026-09-22', -230, 'PAYMENT - THANK YOU'), billsBack('2026-09-25'),
    card('2026-09-25', 230, 'PAYMENT REVERSED'), other()], [[EVENING, 385, [85, 300]], [LATE, 385, [85, 300]], [FRESH, 385, [85, 300]]]],
  ['the same without the outside payment', [...BOUGHT, ...SAVINGS, bills('2026-09-22'), billsBack('2026-09-25')], [[EVENING, 300, [300]], [LATE, 300, [300]]]],
];

const plain = html => String(html).replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const money = text => (/^\$[\d,]+$/.test(text) ? Number(text.replace(/[$,]/g, '')) : text);
async function shown(data, start) {
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod(start);
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === start);
  const sheet = page.sandbox.StackSheet.html(page.context(), 'card:travelvisa'), credit = page.blockHtml('credit');
  const item = label => money(plain((sheet.match(new RegExp('<dt>' + label + '</dt>(<dd.*?</dd>)')) || ['', ''])[1]));
  const pairs = credit.split('data-stack-sheet="card:').slice(1).map(part => plain(part.split('stack-credit-fig')[1].split('</button>')[0]).replace(/^.*?>/, '').trim().split(' / ').map(money));
  const own = credit.split('data-stack-sheet="card:').slice(1).findIndex(part => part.startsWith('travelvisa"'));
  const { credit: ignored, ...summary } = view.stackSummary;
  return { row: pairs[own], sum: pairs.reduce((sum, pair) => [sum[0] + pair[0], sum[1] + pair[1]], [0, 0]),
    head: plain(credit.split('data-stack-credit-total>')[1].split('</span><span class="stack-credit-go"')[0]).split(' / ').map(money),
    bar: Number(/class="stack-credit-bar"[^>]*><i style="width:([\d.]+)%"/.exec(credit)[1]), paidBack: item('Paid back'), owing: item('Still owing'), spent: item('Spent'),
    list: [...sheet.matchAll(/Payment sent<\/span><span[^>]*>\+?([^<]*)</g)].map(m => money(m[1])).sort((a, b) => a - b),
    rest: JSON.stringify([summary, view.bills, view.householdBudget, view.predictedEndingBalanceTerms, view.balanceAfterDeductions]) };
}

(async () => {
  await driver.ready;
  const failures = [];
  for (const [name, rows, readings] of CASES) {
    const session = driver.session(), all = rowsFor({ rows: () => rows });
    let last = null, data = null;
    // The first reading of a session only starts it.
    for (const [[day, hour, feed], paid, list, start = P] of [[['2026-09-28', 12, 'fresh']], ...readings]) {
      if (last !== day + hour) {
        const snapshot = H.snapshot(all, at(day, hour) - 600000), account = snapshot.accounts.find(a => a.id === H.ACCT.travelvisa);
        const before = H.iso(at(new Date(Date.parse(day) - 864e5).toISOString().slice(0, 10), 20));
        for (const key of ['last_fetch', 'plaid_last_successful_update']) {
          if (feed === 'late') account[key] = before;
          if (feed === 'silent') delete account[key];
        }
        ({ data } = await session.refresh(H.canonical(), H.iso(at(day, hour)), snapshot, 'ok', false));
        last = day + hour;
      }
      if (paid === undefined) continue;
      const page = await shown(data, start), where = name + ', ' + day + ' ' + hour + ' ' + feed + ', ' + start;
      try {
        assert.deepEqual([page.row[0], page.paidBack, page.list], [paid, paid, list], where + ': the row, the sheet and its list');
        assert.equal(list.reduce((sum, amount) => sum + amount, 0), paid, 'the hand figure is the sum of the list');
        assert.deepEqual(page.head, page.sum, where + ': the head is the sum of its rows');
        assert.equal(page.bar, Number((Math.min(1, page.head[0] / page.head[1]) * 100).toFixed(1)), where + ': the bar follows the head');
        if (start === P && day < NEXT) assert.deepEqual([page.row[1], page.spent, page.owing], [740, 740, 740 - paid], where + ': bought and still owing');
      } catch (error) { failures.push(error.message + '\n' + JSON.stringify({ row: page.row, paidBack: page.paidBack, owing: page.owing, list: page.list, head: page.head, bar: page.bar })); }
    }
    console.log((failures.length ? '...  ' : 'PASS ') + name);
  }
  assert.equal(failures.length, 0, failures.join('\n'));
  // The same moment with the card late and not late: nothing else on the page differs.
  const read = async late => {
    const session = driver.session(), all = rowsFor({ rows: () => ALL });
    let data;
    for (const [day, hour] of [['2026-09-28', 12], ['2026-09-29', 12], ['2026-09-30', 8]]) {
      const snapshot = H.snapshot(all, at(day, hour) - 600000), account = snapshot.accounts.find(a => a.id === H.ACCT.travelvisa);
      if (late && day === '2026-09-30') account.last_fetch = account.plaid_last_successful_update = H.iso(at('2026-09-29', 20));
      ({ data } = await session.refresh(H.canonical(), H.iso(at(day, hour)), snapshot, 'ok', false));
    }
    return shown(data, P);
  };
  const [late, fresh] = [await read(true), await read(false)];
  assert.deepEqual([late.row, late.head, late.bar], [fresh.row, fresh.head, fresh.bar]);
  console.log('PASS what a card was paid back is the whole amount');
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => driver.close());
