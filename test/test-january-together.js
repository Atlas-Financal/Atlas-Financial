'use strict';
/* #2762, #2766, #2769 and #2771 on one tree. Where two of them, or one and main, say something about the same line, both have to hold.
 * Real refresh, both savers, the real page; an archive in memory only; invented households.
 *
 * A. September 18 to October 1: pay 3,100, bills 250 and a fee of 30 in two halves, minimums 82 paid, groceries 820, 80 bought on one card and
 *    30 repaid, 40 bought on another and nothing repaid. 3,100 - 280 - 82 - 820 - 120 = 1,798. (test/lib/refresh-household)
 * B. December 18 to 31, one day after the other over the payday of January 1. By hand, before the first run:
 *      pay 2,000; Budget 400; a bill of 120 due December 24, linked, paid on December 30.
 *      while it runs                            2,000 - 400 - 120       = 1,480   the bill waiting, late and paid
 *      140 bought, and 60 on a card             inside the 400             1,480
 *      50 the bank moves to Savings by itself, and back two days later      1,480   no spending, on no day
 *      December 31, 10:00: the last reading. That evening 60 goes to the card, for the 60 the Budget has counted already.
 *      January 1 and 2, the bank still at December 31: nothing new is known  1,480   an estimate, and nothing is saved
 *      January 3, the first reading after it    2,000 - 200 - 120       = 1,680   saved, once, by the refresh and by the timer alike
 *      with 75 to the card in place of 60, 15 beyond what was bought:       1,665
 *    January 1 to 14: 2,000 - 400 = 1,600 on every day.
 * C. The change of version: page and record of a period the older version had read, below.
 * `node test/test-january-together.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission'); // loaded before the first reading, as in a server that has been running
const { loadStackPage, stripMarkup } = require('./lib/budget-page-harness');
const rules = structuredClone(identity), rule = more => rules.rules.push({ direction: 'debit', ...more });
for (const atlasAccountId of ['chequing-a', 'chequing-b']) {
  rule({ eventId: 'fees', requiredCurrency: 'cad', payeePattern: 'Invented Account Fee', payeePatterns: ['Invented Account Fee'], payeeMatchMode: 'exact',
    atlasAccountId, postingDateRule: 'covers-early-or-due-on-or-before-posting', earlyPayLookaheadDays: 1, settlesWhen: 'two-leg-sum' });
}
rule({ eventId: 'waste', atlasAccountId: 'chequing-a', payeePattern: 'Invented Waste Collection', lunchMoneyRecurringIds: ['7001'], requiredPostingEvidence: 'posted' });
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity: rules });
driver.setMap(H.accountMap);

const text = html => stripMarkup(String(html || '')).replace(/\s+/g, ' ').trim();
const row = (acct, date, cents, more = {}) => ({ acct, date, cents, from: at(date, 8), ...more });
const toCard = (cents, date, more) => [row('chequing-a', date, cents, { cat: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa', ...more }),
  row('travelvisa', date, -cents, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU', ...more })];
const viewOf = (list, start) => list.payPeriodViews.find(item => item.start === start);
const closes = (session, start) => session.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === start)
  .map(item => item.publication.closeStackSurplus.amount);
async function shown(data, start) {
  const page = await loadStackPage({ data, periods: [] });
  page.selectPeriod(start);
  const ctx = page.context();
  return { page, ctx, view: viewOf(ctx.recommendation, start), sheet: item => text(page.sandbox.StackSheet.html(ctx, item)), waterfall: text(page.blockHtml('waterfall')) };
}
const tests = {};

// Household A, read on the last evening, on the first day after it, and saved.
const A = '2026-09-18';
async function september(extra = []) {
  const canonical = () => { const data = H.canonical(); data.plan.bills.push({ id: 'fees', label: 'Invented account fees', amount: 30, day: 30, payee: 'Invented Account Fee', frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' }); return data; };
  const rows = rowsFor({ rows: () => [row('chequing-b', '2026-09-25', 82000), row('travelvisa', '2026-09-22', 8000), ...toCard(3000, '2026-09-25'), row('tdcc', '2026-09-23', 4000),
    ...['chequing-a', 'chequing-b'].map(acct => row(acct, '2026-09-30', 1500, { cat: 'Misc', payee: 'Invented Account Fee' })), ...extra] });
  const session = driver.session(), read = async (date, hour, save) => {
    const { data } = await session.refresh(canonical(), H.iso(at(date, hour)), H.snapshot(rows, at(date, hour) - 60000), 'ok', save), x = await shown(data, A);
    assert.equal(!!x.view.capturedClose, save, date);
    return { ...x, data, fee: driver.advise(data).billHistory.fees.find(entry => entry.date === '2026-09-30').paidConfirmed };
  };
  return { evening: await read('2026-10-01', 20, false), ended: await read('2026-10-02', 12, false), saved: await read('2026-10-05', 12, true) };
}
const cardSheet = (x, id) => ['Spent', 'Paid back', 'Still owing'].map(name => (x.sheet('card:' + id).match(new RegExp(name + ' (\\S+)')) || [])[1]);

// main (#2765): a move of own money that the ledger files under card payments is no payment to a card. #2769 (#2507): a period that has ended and is
// not saved yet shows what every card bought and was paid back, as on its last evening.
tests['Credit: an ended period shows its cards, and a move of own money is on none of them, before and after the save'] = async () => {
  for (const account of ['chequing-a', 'savings']) {
  const { evening, ended, saved } = await september([row(account, '2026-09-28', 1900, { cat: 'Credit Card Payment', payee: 'QW101 TFR-TO 6359999' })]);
  const head = x => text(x.page.blockHtml('credit')).match(/\$[\d,.]+ \/ \$[\d,.]+/)[0];
  for (const x of [evening, ended]) assert.deepEqual([cardSheet(x, 'travelvisa'), cardSheet(x, 'tdcc')], [['$80', '$30', '$50'], ['$40', '$0', '$40']]);
  // 30 + 82 paid back of 120 + 82: the 19 is in neither.
  assert.deepEqual([head(ended), head(saved)], ['$112 / $202', '$112 / $202']);
  assert.equal(ended.view.stackSummary.credit.unconfirmedPayments[0].ownMove, true, 'the case is the one meant');
  // A saved period with such a row still open keeps it off the paid side too.
  const credit = viewOf(driver.advise(saved.data), A).stackSummary.credit;
  assert.deepEqual([credit.unconfirmedPayments.map(item => item.ownMove), credit.unassignedConfirmed.amount], [[true], 0]);
  }
};
// main (#2765): a bill the bank took from two accounts, together its plan, is paid. #2769 (#2742): a bill keeps its check when the period is saved.
tests['Bills: a fee from two accounts has its check while it runs, after the end and after the save'] = async () => {
  const { evening, ended, saved } = await september();
  assert.deepEqual([evening.fee, ended.fee, saved.fee], [true, true, true]);
  assert.deepEqual([evening, ended, saved].map(x => x.view.stackSummary.surplus.amount), [1798, 1798, 1798]);
};

// Household B.
const B = '2026-12-18', JAN = '2027-01-01', OPENING = '2026-11-20', MASK = { 'chequing-b': '5274', savings: '8391' };
function december() {
  const data = H.canonical(), { plan } = data;
  data.meta.asOf = plan.opening.asOf = plan.cardPurchaseCoverage.opening.asOf = OPENING;
  for (const item of [...plan.startingCash.breakdown, ...(plan.startingCash.heldElsewhere || []), ...data.debts]) item.evidenceDate = OPENING;
  plan.savingsPoolObservation.asOf = OPENING;
  for (const item of plan.savingsPoolObservation.accounts) item.evidenceDate = OPENING;
  plan.income = [{ ...plan.income[0], anchor: OPENING, amount: 2000 }];
  plan.bills = [{ id: 'waste', label: 'Invented Waste Collection', payee: 'Invented Waste Collection', amount: 120, day: 24, frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' }];
  plan.budget.categories = [{ ...plan.budget.categories[0], plannedPayday: 400 }];
  plan.obligations = []; plan.commitments = [];
  return data;
}
const EVENING = at('2026-12-31', 20), moved = (date, from, to) => [[from, 5000, 'PTS TO: 0045612' + MASK[to]], [to, -5000, 'PTS FRM: 0045612' + MASK[from]]]
  .map(([acct, cents, oname], i) => row(acct, date, cents, { cat: null, payee: 'Invented transfer', oname, plaid: `M${date}${i}` }));
const decemberRows = paid => [...[OPENING, '2026-12-04', B, JAN, '2027-01-15'].map(date => row('chequing-a', date, -200000, { cat: 'Payroll', payee: 'Invented Employer', from: at(date, 2) })),
  ...['2026-11-24', '2026-12-30'].map(date => row('chequing-a', date, 12000, { cat: 'Utilities', payee: 'Invented Waste Collection', raw: { recurring_id: 7001 } })),
  row('chequing-b', '2026-12-20', 14000), row('travelvisa', '2026-12-22', 6000), ...moved('2026-12-26', 'chequing-b', 'savings'), ...moved('2026-12-28', 'savings', 'chequing-b'),
  ...toCard(paid, '2026-12-31', { from: EVENING })].map((item, i) => ({ id: 7000 + i, cat: 'Groceries', payee: 'Invented Grocer', ...item }));
function bank(rows, time) {
  const read = H.snapshot(rows, time);
  for (const account of read.accounts) { const id = Object.keys(H.ACCT).find(key => H.ACCT[key] === account.id); if (MASK[id]) account.mask = MASK[id]; }
  return read;
}
const LAST = at('2026-12-31', 10), DAYS = [['2026-12-21', 12], ['2026-12-25', 12], ['2026-12-27', 12], ['2026-12-29', 12], ['2026-12-30', 20], ['2026-12-31', 11, LAST],
  [JAN, 5, LAST], ['2027-01-02', 9, LAST], ['2027-01-03', 9], ['2027-01-04', 9], ['2027-01-06', 9]];
for (const [paid, close] of [[60, 1680], [75, 1665]]) {
  tests[`day by day over a payday, ${paid} to the card on the last evening`] = async () => {
    const rows = decemberRows(paid * 100);
    for (const saver of ['the refresh', 'the timer']) {
      const session = driver.session(), byTimer = saver === 'the timer';
      for (const [day, hour, time = at(day, hour) - 600000] of DAYS) {
        const what = `${day}, ${saver}`, ended = day >= JAN, read = time > EVENING;
        if (day === '2027-01-04') session.restart();
        if (byTimer && ended) await session.timed(december(), H.iso(at(day, hour)), bank(rows, time), { start: B, end: '2026-12-31' });
        const { data } = await session.refresh(december(), H.iso(at(day, hour)), bank(rows, time), 'ok', !byTimer);
        const { view, waterfall, ctx } = await shown(data, B), { amount, trust } = view.stackSummary.surplus;
        assert.equal(amount, read ? close : 1480, what);
        assert.match(waterfall, new RegExp(`Surplus after deductions \\+\\$${(read ? close : 1480).toLocaleString('en-US')}`), what);
        if (ended && !read) assert.equal(trust, 'estimated', what + ': not the last word');
        assert.deepEqual(closes(session, B), read ? [close] : [], what);
        if (ended) assert.equal(viewOf(ctx.recommendation, JAN).stackSummary.surplus.amount, 1600, what + ', the new period');
      }
    }
  };
}
// #2762 (#2523): what the last reading took off besides the Budget is kept, so that a late card payment comes off once. #2769 (#2742): what every
// card had been paid back at that reading is kept, for the close of the timer. One reading, both, and neither where the other is asked for.
tests['the last reading keeps what it took off and what the cards had been paid back'] = async () => {
  const rows = [...decemberRows(7500), ...toCard(2000, '2026-12-23')].map((item, i) => ({ ...item, id: 7000 + i })), session = driver.session();
  const read = async (day, hour, time) => (await session.refresh(december(), H.iso(at(day, hour)), bank(rows, time), 'ok', false)).data;
  await read('2026-12-21', 12, at('2026-12-21', 11));
  const evening = await read('2026-12-31', 11, LAST);
  const { readings: [reading], reads } = (await read('2027-01-03', 9, at('2027-01-03', 8))).liveOverlay.closedPeriods;
  assert.deepEqual(reading, { start: B, end: '2026-12-31', amount: 1480, budget: 400, asOf: '2026-12-31', unnamed: 0, beside: 0, held: 0 });
  const { beside, paid } = reads.find(item => item.start === B).list.at(-1), cards = back => Object.fromEntries(back.rows);
  assert.equal(beside, 3500, '95 paid to the card, 60 bought on it');
  assert.equal(paid[0].at, evening.liveOverlay.fetchedAt, 'as of the last reading');
  assert.equal(cards(paid[0].back).cashback, 0, 'nothing then, nothing now: known');
  assert.equal(cards(paid[0].back).travelvisa, null, '20 then, 95 now: not known for the moment between');
};

// The change of version in January. The older version counts the bank's own 50 to Savings as spent and has read the ended period for days, unsaved.
// This one starts on what it kept and saves. By hand, household A without the fee and the cards: 3,100 - 250 - 82 - 820 = 1,948, on the page as in
// the record; with 30 more bought in the period and first seen after the save 1,918, the record as it was. Had the older version saved it, its 1,898
// would stand, and 1,868 with the 30. Here a bank read without the accounts' last digits stands for the older version: it counts the 50 the same way.
const ENDS = { 'chequing-b': '5274', savings: '8391' };
for (const saver of ['the refresh', 'the timer']) for (const [name, known, restart, hand, late] of [
  ['the older version read it, this one saves it', '2026-10-05', true, 1948, 1918],
  ['the same without a new start', '2026-10-05', false, 1948, 1918],
  ['the older version had saved it', '2026-10-07', true, 1898, 1868]]) {
  // Filed otherwise while one version runs, and the timer saves before the server has read it: no telling whether the close had it. It then reads
  // 50 too low on the page, as before.
  if (!restart && saver === 'the timer') continue;
  tests[`page and record say the same: ${name}, ${saver}`] = async () => {
    const session = driver.session(), rows = rowsFor({ rows: () => [row('chequing-b', '2026-09-25', 82000), row('chequing-b', '2026-09-30', 3000, { from: at('2026-10-08', 8) }),
      ...[['chequing-b', 5000, 'PTS TO: 0045612' + ENDS.savings], ['savings', -5000, 'PTS FRM: 0045612' + ENDS['chequing-b']]]
        .map(([acct, cents, oname], i) => row(acct, '2026-09-24', cents, { cat: null, payee: 'Invented transfer', oname, plaid: 'V' + i }))] });
    for (const [day, hour] of [['2026-10-01', 20], ['2026-10-02', 12], ['2026-10-04', 12], ['2026-10-05', 12], ['2026-10-06', 12], ['2026-10-07', 12], ['2026-10-09', 12], ['2026-10-16', 12]]) {
      const time = at(day, hour), save = day >= '2026-10-05', read = when => {
        const own = H.snapshot(rows, when);
        for (const account of own.accounts) { const id = Object.keys(H.ACCT).find(key => H.ACCT[key] === account.id); if (ENDS[id] && day >= known) account.mask = ENDS[id]; }
        return own;
      };
      if (day === known && restart || day === '2026-10-16') session.restart();
      if (save && saver === 'the timer') await session.timed(H.canonical(), H.iso(time - 600000), read(time - 660000), { start: A, end: '2026-10-01' });
      const { view } = await shown((await session.refresh(H.canonical(), H.iso(time), read(time - 60000), 'ok', save)).data, A), what = day + ' ' + hour;
      assert.deepEqual(closes(session, A), save ? [hand] : [], what + ', the record');
      assert.equal(view.stackSummary.surplus.amount, !save ? 1898 : day < '2026-10-08' ? hand : late, what + ', the page');
    }
  };
}

(async () => {
  await driver.ready;
  const log = console.log, err = console.error; console.log = console.error = () => {};
  await driver.session().refresh(H.canonical(), H.iso(at('2026-10-01', 9)), H.snapshot(rowsFor({ rows: () => [] }), at('2026-10-01', 8)), 'ok', false); // a process's first refresh has no reading
  let failed = 0;
  for (const [name, test] of Object.entries(tests).filter(([name]) => !process.argv[2] || name.includes(process.argv[2]))) {
    try { await test(); log('ok - ' + name); }
    catch (error) { failed++; log('NOT OK - ' + name + '\n  ' + error.message.split('\n').slice(0, 24).join('\n  ')); }
  }
  console.log = log; console.error = err;
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { process.stderr.write(error.stack + '\n'); process.exit(1); });
