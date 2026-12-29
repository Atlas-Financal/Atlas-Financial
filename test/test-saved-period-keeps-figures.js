'use strict';
/* A pay period keeps on the page what it showed before it was saved (#2742; Manual page 22): whose income it was, its Credit line, and
 * the tick of every bill it was saved as paid with.
 * Through the real refresh, the timed save before anybody looks, and the real page, in an invented household (test/lib/refresh-household).
 * By hand, the period Sep 18 to Oct 1. Pay 2,400 (Dale) and 700 (Amanda), 45 from a buyer: 3,145. Bills 250. Groceries 820 and 30 on a card
 * without a minimum. Minimums 12, 10 and 60 on others, paid. Credit: paid back 82, to pay 30 + 82 = 112.
 *   Surplus 3,145 - 250 - 850 - 82 = 1,963.
 * A payment of 40 that names no card when the period is saved comes off. Its name afterwards changes nothing there, and what was paid
 * back then is not known: a dash. Nothing here rewrites a record: it is read again at the end.
 * `node test/test-saved-period-keeps-figures.js` */
const { test, before, after } = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity });
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const { carry } = require('../scripts/closed-period-display');
driver.setMap(H.accountMap);
before(() => driver.ready);
after(() => driver.close());

const P = '2026-09-18', END = '2026-10-01', SAVE = ['2026-10-02', 0.1], FIRST = ['2026-10-02', 7.5];
const row = (acct, date, cents, more = {}) => ({ acct, date, cents, from: at(date, 8), ...more });
const ROWS = [row('chequing-b', '2026-09-25', 82000), row('tdcc', '2026-09-22', 3000),
  row('chequing-a', '2026-09-24', -4500, { cat: 'Payroll', payee: 'Invented Buyer' })];
const canonical = () => { const data = H.canonical(); data.plan.income.find(stream => stream.id === 'clinic').label = 'Invented Tennis BC pay'; return data; };
const text = html => stripMarkup(String(html || '')).replace(/\s+/g, ' ').trim();
const LINES = ['dale', 'amanda', 'other', 'total', 'credit', 'surplus'];
const HAND = { dale: '$2,400', amanda: '$700', other: '$45', total: '$3,145', credit: '$82 / $112', surplus: '+$1,963' };

async function shown(data, start = P) {
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod(start);
  const html = page.blockHtml('waterfall'), ctx = page.context(), view = ctx.recommendation.payPeriodViews.find(item => item.start === start);
  const line = name => { const own = text('<' + html.split(`data-row="${name}"`)[1].split(/<\/button>|<\/li>|<\/div>\s*(?:<\/section>|<div)/)[0]); return (own.match(/(?:[+−]?\$[\d,.]+|—)(?: \/ (?:\$[\d,.]+|—))?/) || [''])[0]; };
  const sheet = (kind, id) => { const bill = (view.bills || []).find(item => item.id === id); return bill && page.sandbox.StackSheet.html(ctx, `${kind}:${id}@${bill.date}`); };
  return { saved: !!view.capturedClose, view, sheet, lines: Object.fromEntries(LINES.map(name => [name, line(name)])) };
}
// Reads [date, hour, 'restart' | 'forget'], after the timed save unless `save` is false.
async function play(reads, { rows = ROWS, save = true } = {}) {
  const shared = { rows: [], picture: null }, session = driver.session(shared), all = rowsFor({ rows: () => rows }), out = [];
  const snapshot = (date, hour) => H.snapshot(all, at(date, hour) - 60000);
  if (save) assert.equal(await session.timed(canonical(), H.iso(at(...SAVE)), snapshot(...SAVE), { start: P, end: END }), 'appended');
  const record = JSON.stringify(shared.rows[0]);
  for (const [date, hour, restart] of reads) {
    if (restart === 'forget') shared.picture = null;
    if (restart) session.restart();
    const { data } = await session.refresh(canonical(), H.iso(at(date, hour)), snapshot(date, hour), 'ok', save);
    out.push({ at: date, data, ...await shown(data) });
  }
  if (save) assert.equal(JSON.stringify(shared.rows[0]), record, 'the record is as it was saved');
  return out;
}

test('income and Credit read the same before the save, after it, after a restart and months later', async () => {
  const open = (await play([['2026-10-01', 20], FIRST], { save: false })).at(-1);
  // The finished cards of a period that is not saved yet count no purchase in what there was to pay; that is as it was.
  assert.deepEqual([open.saved, open.lines], [false, { ...HAND, credit: '$82 / $82' }], 'not saved yet');
  for (const x of await play([FIRST, ['2026-10-03', 12], ['2026-10-05', 12, 'restart'], ['2026-10-16', 12], ['2026-11-01', 12], ['2027-01-20', 12]])) {
    assert.deepEqual([x.saved, x.lines], [true, HAND], x.at);
  }
});

test('a card payment that got its name after the save: a dash for what was paid back, everything else as saved', async () => {
  const pay = more => row('chequing-a', '2026-09-28', 4000, { id: 9201, cat: 'Transfer', payee: 'AB123 TFR-TO C/C', ...more });
  const rows = [...ROWS, pay({ until: at('2026-10-02', 3) }), pay({ notes: 'card payment: Travel Visa', from: at('2026-10-02', 3) }),
    row('travelvisa', '2026-09-28', -4000, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at('2026-10-02', 3) }), row('travelvisa', '2026-09-26', 5000)];
  // 50 bought on that card as well: 1,963 - 50 - 40 = 1,873, and 162 to pay.
  for (const x of await play([FIRST, ['2026-10-05', 12, 'restart']], { rows })) assert.deepEqual(x.lines, { ...HAND, credit: '— / $162', surplus: '+$1,873' }, x.at);
});

test('a purchase that comes in after the save takes nothing from the Credit line', async () => {
  const late = row('chequing-b', '2026-09-30', 8000, { from: at('2026-10-02', 3) });
  for (const x of await play([FIRST, ['2026-10-05', 12]], { rows: [...ROWS, late] })) assert.deepEqual(x.lines, { ...HAND, surplus: '+$1,883' }, x.at);
});

test('income comes from the record alone, and a record that does not say keeps its dash', async () => {
  const [{ data }] = await play([FIRST]), split = edit => {
    const copy = structuredClone(data), saved = copy.periodHistory.find(item => item.content.kind === 'closing').content.publication;
    edit(saved, copy.plan);
    const { income } = driver.advise(copy).payPeriodViews.find(view => view.start === P).stackSummary;
    return ['dale', 'amanda', 'other', 'total'].map(key => income[key].amount);
  };
  assert.deepEqual(split(() => {}), [2400, 700, 45, 3145]);
  assert.deepEqual(split((_, plan) => { for (const stream of plan.income) stream.incomeClass = 'other'; }), [2400, 700, 45, 3145], 'a class given since moves nothing');
  for (const [what, edit] of [['no other income', saved => { delete saved.otherIncome; }], ['its other income unknown', saved => { saved.otherIncome = { amount: null }; }],
    ['no income rows', saved => { delete saved.income; }], ['rows that do not add up', saved => { saved.income[0].actual = -2399.99; }],
    ['a pay the plan no longer knows', (_, plan) => { plan.income = plan.income.filter(stream => stream.id !== 'clinic'); }]]) {
    assert.deepEqual(split(edit), [null, null, null, 3145], what);
  }
});

test('a bill saved as paid keeps its tick, and no other bill gets one', async () => {
  const reads = [FIRST, ['2026-10-16', 12], ['2026-10-30', 12], ['2026-11-13', 12]];
  const x = (await play(reads)).at(-1), tick = html => (html.match(/stack-sheet-check/g) || []).length;
  const own = await shown(x.data, '2026-10-30');
  assert.equal(own.saved, true);
  // Paid on Oct 3 and Nov 3, both periods saved: this one's tick and the earlier one's.
  assert.equal(tick(own.sheet('mortgage', 'mortgage-pay')), 2);
  assert.match(text(own.sheet('mortgage', 'mortgage-pay')), /\$1,300/);
  const marks = edit => {
    const data = structuredClone(x.data), bill = data.periodHistory.filter(item => item.content.kind === 'closing').flatMap(item => item.content.publication.bills)
      .find(item => item.id === 'mortgage-pay' && item.date === '2026-10-03');
    edit(bill);
    return driver.advise(data).billHistory['mortgage-pay'].find(entry => entry.date === '2026-10-03').paidConfirmed;
  };
  assert.equal(marks(() => {}), true);
  assert.equal(marks(bill => { bill.actual = 1310; }), true, 'paid above its plan: the period counted that');
  assert.equal(marks(bill => { bill.actual = 900; }), false, 'below its plan: the record does not say whether that was all of it');
  assert.equal(marks(bill => { bill.actual = null; }), false, 'marked paid without a payment');
  assert.equal(marks(bill => { bill.status = 'still due'; }), false, 'a part of it');
  assert.equal(marks(bill => { Object.assign(bill, { status: 'planned', settlement: 'unverified', actual: null }); }), false, 'not paid');
});

test('a reading kept by the version before learns what it lacks from the first reading of a new server', () => {
  const overlay = { paydayViewAsOf: '2026-10-20' }, data = { plan: H.canonical().plan, liveOverlay: overlay, meta: { asOf: '2026-10-20' } };
  const read = (more = {}) => ({ at: 'then', rows: [], credit: { paid: 82, rows: [['mbna', 10, 0, 0]] }, ...more });
  const learned = (kept, fresh) => carry({ data: { ...data, liveOverlay: { ...overlay, closedPeriods: { reads: [{ start: P, end: END, list: [kept] }] } } } }, data,
    { start: '2026-10-02', end: '2026-10-15', base: {}, older: [{ start: P, end: END, read: fresh }] }).reads.find(item => item.start === P).list[0];
  assert.deepEqual(learned(read(), read({ at: 'now', taken: [1, 2] })), read({ taken: [1, 2] }));
  assert.deepEqual(learned(read(), read({ at: 'now', taken: [1, 2], credit: { paid: 90, rows: [] } })), read(), 'other card figures: not the same reading');
  assert.deepEqual(learned(read({ taken: [3, 4] }), read({ at: 'now', taken: [1, 2] })), read({ taken: [3, 4] }), 'what a reading said itself stands');
});
