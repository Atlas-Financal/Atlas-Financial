'use strict';
/* A saved pay period keeps the card minimums it was saved with (Amendment 3.12; Manual page 11): a newer minimum in the plan is for the
 * periods after it. Through the real refresh path, reading after reading, in an invented household (test/lib/refresh-household), with the
 * plan changed after the period was saved, on the same server and after a restart.
 * By hand, the period Sep 18 to Oct 1. Minimums 12 and 10 on two cards and 60 on the line of credit, each paid in full. 8 bought on
 * the first card, less than its minimum: 12 of 12. 25 bought on the second, more than its minimum: 10 of 25. The line: 60 of 60.
 *   paid back 12 + 10 + 60 = 82; to pay 12 + 25 + 60 = 97. Nothing is owing on a minimum that was paid.
 * The period Oct 2 to Oct 15. Of a minimum of 25, 15 was sent on Sep 28 and 10 on Oct 8: the row asks for the rest only, 10 of 10. With
 * the minimums of 20 and 15 on two other cards, paid in full: 45 of 45. Also months later, when only the saved record is left.
 * `node test/test-closed-period-minimum.js` */
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
driver.setMap(H.accountMap);
before(async () => { await driver.ready; await play(null, READS.slice(0, 1), false); }); // first use loads every module
after(() => driver.close());

const P = '2026-09-18', FIRST = '2026-10-02', CARDS = ['triangle', 'mbna', 'heloc'];
const buy = (acct, cents) => ({ acct, date: '2026-09-22', cents, from: at('2026-09-22', 8) });
const ROWS = [{ acct: 'chequing-b', date: '2026-09-25', cents: 82000, from: at('2026-09-25', 8) }, buy('triangle', 800), buy('mbna', 2500)];
const READS = [[FIRST, 7.5], ['2026-10-03', 12], ['2026-10-05', 12, 'restart'], ['2026-10-16', 12], ['2026-11-01', 12]];
const canonical = edit => { const data = H.canonical(); if (edit) data.plan.obligations = data.plan.obligations.map(edit).filter(Boolean); return data; };
const minimums = to => row => (to[row.debtId] === undefined ? row : to[row.debtId] && { ...row, amount: to[row.debtId] });

// What the page prints of the period: the Credit rows and heading, the lines under Income, and each card's own sheet.
async function shown(data, start = P, cards = CARDS) {
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod(start);
  const text = html => stripMarkup(String(html || '')).replace(/\s+/g, ' ').trim();
  const view = driver.advise(data).payPeriodViews.find(item => item.start === start), credit = view.stackSummary.credit;
  const pair = row => (row ? [row.paid, row.total] : null), line = id => credit.lines.find(item => item.id === id);
  return { saved: view.capturedClose?.kind, recordOnly: view.capturedClose?.savedOnly === true, surplus: view.stackSummary.surplus.amount, rows: cards.map(id => pair(line(id).creditRow)), head: pair(credit.totals.rowTotals), left: credit.totals.rowsLeft,
    blocks: ['waterfall', 'credit', 'bills', 'budget'].map(name => text(page.blockHtml(name))),
    sheets: Object.fromEntries(cards.map(id => [id, text(page.sandbox.StackSheet.html(page.context(), 'card:' + id))])) };
}
// The plan is changed (`edit`) from the second reading on: the period is saved by then.
async function play(edit, reads = READS, look = true) {
  const shared = { rows: [], picture: null }, session = driver.session(shared), rows = rowsFor({ rows: () => ROWS }), out = [];
  for (const [date, hour, restart] of reads) {
    if (restart) session.restart();
    const { data } = await session.refresh(canonical(date === FIRST ? null : edit), H.iso(at(date, hour)), H.snapshot(rows, at(date, hour) - 600000), 'ok');
    if (!look) continue;
    const records = shared.rows.map(row => (typeof row.record === 'string' ? JSON.parse(row.record) : row.record));
    out.push({ date, data, ...await shown(data), record: JSON.stringify(records.filter(row => row.content?.kind === 'closing' && row.content.period.start === P)) });
  }
  return out;
}
const ROW = [[12, 12], [10, 25], [60, 60]], HEAD = [82, 97];
let was;

test('with the plan as it was: the figures by hand, on every later day', async () => {
  was = await play(null);
  for (const x of was) assert.deepEqual([x.saved, x.rows, x.head, x.left], ['closing', ROW, HEAD, 15], x.date); // left: 25 less 10, the other two are paid
});
for (const [what, edit] of [['higher', minimums({ triangle: 19, mbna: 17, heloc: 95 })], ['lower', minimums({ triangle: 9, mbna: 6, heloc: 40 })]]) {
  test('a ' + what + ' minimum in the plan since then changes nothing in the saved period', async () => {
    for (const [i, x] of (await play(edit)).entries()) {
      assert.deepEqual([x.saved, x.rows, x.head], ['closing', ROW, HEAD], x.date);
      assert.match(x.sheets.heloc, /Minimum \$60 Paid back \$60 Still owing \$0/, x.date);
      assert.deepEqual([x.blocks, x.sheets, x.surplus, x.record], [was[i].blocks, was[i].sheets, was[i].surplus, was[i].record], x.date);
    }
  });
}
test('what an earlier period had paid of a minimum stays taken off, also when only the saved record is left', async () => {
  const sent = (id, date, cents) => [{ id, acct: 'chequing-a', date, cents, cat: 'Transfer', payee: 'TR123 TFR-TO C/C', notes: 'card payment: Travel Visa', from: at(date, 8) },
    { id: id + 100, acct: 'travelvisa', date, cents: -cents, cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at(date, 8) }];
  const rows = rowsFor({ rows: () => [ROWS[0], ...sent(9101, '2026-09-28', 1500), ...sent(9102, '2026-10-08', 1000)],
    drop: e => e.kind === 'cardpay' && e.econ.card === 'travelvisa' && e.econ.due < H.day('2026-10-15') });
  const session = driver.session(), raised = minimums({ travelvisa: 40, cashback: 28, tdcc: 21 });
  for (const [date, hour] of [[FIRST, 7.5], ['2026-10-15', 21], ['2026-10-16', 9], ['2026-11-01', 12], ['2027-02-20', 12]]) {
    const { data } = await session.refresh(canonical(date > '2026-10-16' ? raised : null), H.iso(at(date, hour)), H.snapshot(rows, at(date, hour) - 600000), 'ok');
    if (date < '2026-10-16') continue;
    const x = await shown(data, FIRST, ['travelvisa', 'cashback', 'tdcc']);
    assert.deepEqual([x.saved, x.recordOnly, x.rows, x.head], ['closing', date > '2027', [[10, 10], [20, 20], [15, 15]], [45, 45]], date);
  }
});
test('a close that does not say what its minimums were shows a dash, never the plan of today', async () => {
  const raised = minimums({ triangle: 19, mbna: 17, heloc: 95 });
  const [, x] = await play(raised, READS.slice(0, 2)), bare = structuredClone(x.data), gone = structuredClone(x.data);
  for (const record of bare.periodHistory) if (record.content.kind === 'closing') record.content.publication.bills = [];
  gone.plan.obligations = gone.plan.obligations.filter(row => row.debtId !== 'triangle');
  for (const [why, data] of [['no saved rows', bare], ['a saved row the plan no longer knows', gone]]) {
    const page = await shown(data);
    assert.deepEqual([page.saved, page.rows.map(row => row[1]), page.head[1]], ['closing', [null, null, null], null], why);
    assert.match(page.sheets.heloc, /Minimum \u2014 /, why);
    assert.doesNotMatch(JSON.stringify([page.blocks[1], page.sheets]), /\$(19|17|95)\b/, why);
  }
});
