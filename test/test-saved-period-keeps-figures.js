'use strict';
/* A pay period keeps on the page what it showed before it was saved (#2742; Manual page 22): whose income it was, its Credit line, and
 * the tick of every bill it was saved as paid with.
 * Through the real refresh, the timed save before anybody looks, and the real page, in an invented household (test/lib/refresh-household).
 * By hand, the period Sep 18 to Oct 1. Pay 2,400 (Dale) and 700 (Amanda), 45 from a buyer: 3,145. Bills 250. Groceries 820 and 30 on a card
 * without a minimum. Minimums 12, 10 and 60 on others, paid. Credit: paid back 82, to pay 30 + 82 = 112.
 *   Surplus 3,145 - 250 - 850 - 82 = 1,963.
 * The Credit line is the one amount Surplus takes off, 82 (owner, December 29, 2026; #2765), before the save and after it (#2806). The pair, 82 / 112,
 * stands on the Credit card (`pair` below).
 * What a card had been paid back is shown only where it is proved for the moment of the save: the same on the last evening and in the first
 * read after it. Otherwise a dash. Once shown it stays, whatever the ledger does later. Nothing here rewrites a record: it is read again.
 * `node test/test-saved-period-keeps-figures.js` */
const { before, after } = require('node:test'), partTest = require('./lib/case-share').nodeTest(require('node:test')), assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
let driver, hasCases = false;
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
async function prepare() {
  driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity, closeConnections: true });
  driver.setMap(H.accountMap);
  await driver.ready;
  // A process's first refresh has no reading of the bank yet.
  await driver.session().refresh(H.canonical(), H.iso(at('2026-10-01', 9)), H.snapshot(rowsFor({ rows: () => [] }), at('2026-10-01', 8)), 'ok', false);
}
// The list operation registers names only. A real part owns its provider and the
// same one-time warmup, and runs every assigned case with all of its original checks.
const test = (...args) => { const registration = partTest(...args); if (registration) hasCases = true; return registration; };

const P = '2026-09-18', END = '2026-10-01', EVE = ['2026-10-01', 20], SAVE = ['2026-10-02', 0.1], FIRST = ['2026-10-02', 7.5];
const row = (acct, date, cents, more = {}) => ({ acct, date, cents, from: at(date, 8), ...more });
const ROWS = [row('chequing-b', '2026-09-25', 82000), row('tdcc', '2026-09-22', 3000),
  row('chequing-a', '2026-09-24', -4500, { cat: 'Payroll', payee: 'Invented Buyer' })];
const canonical = () => { const data = H.canonical(); data.plan.income.find(stream => stream.id === 'clinic').label = 'Invented Tennis BC pay'; return data; };
const text = html => stripMarkup(String(html || '')).replace(/\s+/g, ' ').trim();
const LINES = ['dale', 'amanda', 'other', 'total', 'credit', 'surplus'];
const HAND = { dale: '$2,400', amanda: '$700', other: '$45', total: '$3,145', credit: '$82', surplus: '+$1,963' }, PAIR = '$82 / $112';

async function shown(data, start = P) {
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod(start);
  const html = page.blockHtml('waterfall'), ctx = page.context(), view = ctx.recommendation.payPeriodViews.find(item => item.start === start);
  const line = name => { const own = text('<' + html.split(`data-row="${name}"`)[1].split(/<\/button>|<\/li>|<\/div>\s*(?:<\/section>|<div)/)[0]); return (own.match(/(?:[+−]?\$[\d,.]+|—)(?: \/ (?:\$[\d,.]+|—))?/) || [''])[0]; };
  const sheet = (kind, id) => { const bill = (view.bills || []).find(item => item.id === id); return bill && page.sandbox.StackSheet.html(ctx, `${kind}:${id}@${bill.date}`); };
  const pair = text(page.blockHtml('credit').split('data-stack-credit-total')[1].split('stack-credit-go')[0]).match(/(?:\$[\d,.]+|—) \/ (?:\$[\d,.]+|—)/)?.[0];
  return { saved: !!view.capturedClose, view, sheet, pair, context: ctx, lines: Object.fromEntries(LINES.map(name => [name, line(name)])) };
}
// Reads [date, hour, 'restart'], with the timed save at its own time unless `save` is false.
async function play(reads, { rows = ROWS, save = true } = {}) {
  const shared = { rows: [], picture: null }, session = driver.session(shared), all = rowsFor({ rows: () => rows }), out = [];
  const snapshot = (date, hour) => H.snapshot(all, at(date, hour) - 60000);
  let record;
  for (const [date, hour, restart] of reads) {
    if (save && !record && at(date, hour) > at(...SAVE)) {
      assert.equal(await session.timed(canonical(), H.iso(at(...SAVE)), snapshot(...SAVE), { start: P, end: END }), 'appended');
      record = JSON.stringify(shared.rows.find(item => item.content?.period?.start === P && item.content.kind === 'closing') || shared.rows[0]);
    }
    if (restart) session.restart();
    const { data } = await session.refresh(canonical(), H.iso(at(date, hour)), snapshot(date, hour), 'ok', save);
    out.push({ at: date, data, ...await shown(data) });
  }
  if (save) assert.ok(shared.rows.some(item => JSON.stringify(item) === record), 'the record is as it was saved');
  return out;
}

test('income and Credit read the same before the save, after it, after a restart and months later', async () => {
  const [open, over] = await play([EVE, FIRST], { save: false });
  assert.deepEqual([open.saved, open.lines, over.saved, over.lines], [false, HAND, false, HAND], 'the last evening, and finished but not saved yet');
  for (const x of await play([EVE, FIRST, ['2026-10-03', 12], ['2026-10-05', 12, 'restart'], ['2026-10-16', 12], ['2026-11-01', 12], ['2027-01-20', 12]])) {
    assert.deepEqual([x.saved, x.lines, x.pair], [x.at !== EVE[0], HAND, PAIR], x.at);
  }
});

test('nobody read the period before payday: what was paid back at the save is not known, and stays a dash', async () => {
  for (const x of await play([FIRST, ['2026-10-05', 12, 'restart']])) assert.deepEqual([x.lines, x.pair], [HAND, '— / $112'], x.at);
});

const CARD = 'card payment: Travel Visa';
const sent = (id, cents, more) => row('chequing-a', '2026-09-28', cents, { id, cat: 'Transfer', payee: 'AB123 TFR-TO C/C', ...more });
const received = (cents, from) => row('travelvisa', '2026-09-28', -cents, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from });
const bought = row('travelvisa', '2026-09-26', 5000);
const cards = x => Object.fromEntries(x.view.stackSummary.credit.lines.filter(line => line.creditRow).map(line => [line.id, line.creditRow.paid]));

// 50 bought on that card as well: 1,963 - 50 = 1,913, and 162 to pay.
test('a card payment that first appears after the saved period was looked at changes nothing in it', async () => {
  for (const cents of [4000, 2500]) {
    const late = at('2026-10-03', 8), rows = [...ROWS, bought, sent(9201, cents, { notes: CARD, from: late }), received(cents, late)];
    for (const x of await play([EVE, FIRST, ['2026-10-04', 12], ['2026-10-05', 12, 'restart'], ['2026-10-20', 12]], { rows })) {
      assert.deepEqual([x.lines.credit, x.pair], ['$82', '$82 / $162'], x.at);
      assert.equal(cards(x).travelvisa, 0, x.at + ': that card had been paid nothing');
    }
  }
});

test('a payment that got its card between the save and the first look: a dash there, also when others take its place in the sum', async () => {
  const at3 = at('2026-10-02', 3);
  for (const [cents, others] of [[4000, []], [4000, [1500, 2500]], [2500, [1100, 1400]]]) {
    const rows = [...ROWS, bought, sent(9201, cents, { until: at3 }), sent(9201, cents, { notes: CARD, from: at3 }), received(cents, at3),
      ...others.map((part, i) => sent(9210 + i, part, { from: at3 }))];
    for (const x of (await play([EVE, FIRST, ['2026-10-05', 12, 'restart']], { rows })).slice(1)) {
      // Taken off without its card at the save: 82 and the payment, 3,145 - 250 - 900 less that is the Surplus.
      assert.deepEqual([x.lines, x.pair], [{ ...HAND, credit: `$${82 + cents / 100}`, surplus: `+$${(1913 - cents / 100).toLocaleString('en-US')}` }, '— / $162'], x.at);
      // While a payment has no card, the page shows the payments of the two minimums as not known to be theirs, so those changed too.
      const { travelvisa, cashback, tdcc, heloc } = cards(x);
      assert.deepEqual([travelvisa, cashback, tdcc, heloc], [null, 0, 0, 60], x.at + ': no card gets a payment it was not seen with');
    }
  }
});

// 60 bought on September 22 and repaid on September 24, on a card without a minimum: 60 of 60 on it, beside the 82 of 112. The bank was
// read on the 23rd and then not before October 5, four days after the period: that reading knows what the card had been paid. Nobody read the last
// day, so the save waits for more days of the bank (scripts/period-open-rows.js), and what that reading knew is still shown after it.
test('repaid between two readings, the second one days after the period: what the first reading after it knew is shown', async () => {
  const { addDays } = require('../public/forecast'), { LIMIT_DAYS } = require('../scripts/period-open-rows'), saves = addDays('2026-10-05', LIMIT_DAYS), after = addDays(saves, 1);
  const rows = [...ROWS, row('cashback', '2026-09-22', 6000), row('chequing-a', '2026-09-24', 6000, { id: 9301, cat: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: TD Cash Back Visa' }),
    row('cashback', '2026-09-24', -6000, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU' })];
  // 30 more to that card, dated in the period and first seen later: nothing of it was in the save.
  const later = [row('chequing-a', '2026-09-30', 3000, { id: 9302, cat: 'Transfer', payee: 'AB124 TFR-TO C/C', notes: 'card payment: TD Cash Back Visa', from: at(after, 8) }),
    row('cashback', '2026-09-30', -3000, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU', from: at(after, 8) })];
  const all = rowsFor({ rows: () => [...rows, ...later] }), session = driver.session();
  const days = Array.from({ length: LIMIT_DAYS + 1 }, (_, n) => addDays('2026-10-05', n));
  for (const [date, hour] of ['2026-09-23', ...days, addDays(after, 1), '2026-10-16'].map(day => [day, 12])) {
    const { data } = await session.refresh(canonical(), H.iso(at(date, hour)), H.snapshot(all, at(date, hour) - 60000));
    const x = await shown(data);
    if (date < saves) { assert.equal(x.saved, false, date); continue; }
    assert.deepEqual([x.saved, cards(x).cashback, x.pair], [true, 60, '$142 / $172'], date); // 82 + 60 of 112 + 60
  }
  // Saved by the timer on the night after the period, from a reading of its own: what the card had been paid by then the server did not see.
  const [x] = (await play([['2026-09-23', 12], ['2026-10-05', 12]], { rows })).slice(1);
  assert.deepEqual([x.saved, cards(x).cashback, x.pair], [true, null, '— / $172']);
});

test('a purchase that comes in after the save takes nothing from the Credit line', async () => {
  const late = row('chequing-b', '2026-09-30', 8000, { from: at('2026-10-02', 3) });
  for (const x of await play([EVE, FIRST, ['2026-10-05', 12]], { rows: [...ROWS, late] })) assert.deepEqual([x.lines, x.pair], [x.at === EVE[0] ? HAND : { ...HAND, surplus: '+$1,883' }, PAIR], x.at);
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
  assert.deepEqual(split((_, plan) => { plan.income = plan.income.filter(stream => stream.id !== 'clinic'); }), [2400, 700, 45, 3145], 'a pay taken out of the plan since');
  assert.deepEqual(split((_, plan) => { for (const stream of plan.income) stream.label = 'Renamed'; }), [2400, 700, 45, 3145], 'renamed since');
  for (const [what, edit] of [['no other income', saved => { delete saved.otherIncome; }], ['its other income unknown', saved => { saved.otherIncome = { amount: null }; }],
    ['no income rows', saved => { delete saved.income; }], ['rows that do not add up', saved => { saved.income[0].actual = -2399.99; }]]) {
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

  // #2742: the selected saved mortgage's headline must use the same saved
  // proof as its history row. By hand: plan 1,300. At 1,300 or 1,310 paid
  // the record proves the whole; 900 or no actual, or still Due, does not.
  // No present-period evidence can restore a missing tick after a save.
  for (const [name, edit, expected] of [
    ['exact', () => {}, true],
    ['above', bill => { bill.actual = 1310; }, true],
    ['below', bill => { bill.actual = 900; }, false],
    ['no payment amount', bill => { bill.actual = null; }, false],
    ['still due', bill => { bill.status = 'still due'; }, false],
    ['unverified', bill => { Object.assign(bill, { status: 'planned', settlement: 'unverified', actual: null }); }, false],
  ]) {
    const data = structuredClone(x.data), bill = data.periodHistory.filter(item => item.content.kind === 'closing').flatMap(item => item.content.publication.bills)
      .find(item => item.id === 'mortgage-pay' && item.date === '2026-11-03');
    edit(bill);
    const before = JSON.stringify(data.periodHistory);
    const own = await shown(data, '2026-10-30');
    const headline = own.sheet('mortgage', 'mortgage-pay').split('<ul class="stack-sheet-hist">')[0];
    assert.equal(tick(headline), expected ? 1 : 0, name + ': selected saved mortgage tick');
    // A later copy of the history can disagree with the archive. It can
    // neither add a false tick to the selected close nor take a proved
    // one away. The amount and settlement stay the captured row's own.
    const latest = own.context.recommendation.billHistory['mortgage-pay'].find(entry => entry.date === '2026-11-03');
    latest.paidConfirmed = !expected;
    const afterHistoryChange = own.sheet('mortgage', 'mortgage-pay').split('<ul class="stack-sheet-hist">')[0];
    assert.equal(tick(afterHistoryChange), expected ? 1 : 0, name + ': later history cannot change the selected tick');
    assert.equal(JSON.stringify(data.periodHistory), before, name + ': archive bytes unchanged');
  }
});

if (hasCases) {
  before(prepare);
  after(() => driver?.close());
}
