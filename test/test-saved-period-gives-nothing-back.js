'use strict';
/* A saved period gives nothing back, and an unsaved one takes nothing over from an older version (tech lead's decision on #2787, December 30). Real
 * refresh, both savers, the real page; an archive in memory only; an invented household.
 *
 * Pay 2,000, a bill of 120 paid, 540 groceries: 1,340. 60 on a card and 60 paid to it on the last day: 1,280. On December 28, 100 leaves the Weekly account:
 * it counts as spent until its Savings side is there. The ended period is read on January 1 at noon and not saved, saved on January 2 at 01:00, read on
 * the 3rd and again on the 6th, when 30 bought on December 29 has come in. By hand: the record 1,180 with the 100 in it, else 1,280; the page 30 less.
 * What the save had more than the first read after it stays too, so a later purchase never hides behind it. Not here: the timer saves before this
 * version's first read after a change of version, and the page is too low; the pull request #2787 names it.
 * `node test/test-saved-period-gives-nothing-back.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
const { H, at, rowsFor, identity } = require('./lib/refresh-household/scenario');
require('../scripts/scoped-card-admission'); // loaded before the first reading, as in a server that has been running
const { loadStackPage } = require('./lib/budget-page-harness');
const rules = structuredClone(identity), rule = more => rules.rules.push({ direction: 'debit', ...more });
rule({ eventId: 'waste', atlasAccountId: 'chequing-a', payeePattern: 'Invented Waste Collection', lunchMoneyRecurringIds: ['7001'], requiredPostingEvidence: 'posted' });
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity: rules });
driver.setMap(H.accountMap);

const row = (acct, date, cents, more = {}) => ({ acct, date, cents, from: at(date, 8), ...more });
const toCard = (cents, date, more) => [row('chequing-a', date, cents, { cat: 'Transfer', payee: 'AB123 TFR-TO C/C', notes: 'card payment: Travel Visa', ...more }),
  row('travelvisa', date, -cents, { cat: 'Transfer', payee: 'PAYMENT - THANK YOU', ...more })];
const viewOf = (list, start) => list.payPeriodViews.find(item => item.start === start);
const closes = (session, start) => session.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === start)
  .map(item => item.publication.closeStackSurplus.amount);
async function shown(data, start) {
  const page = await loadStackPage({ data, periods: [] });
  return { view: viewOf(page.context().recommendation, start) };
}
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
function bank(rows, time) {
  const read = H.snapshot(rows, time);
  for (const account of read.accounts) { const id = Object.keys(H.ACCT).find(key => H.ACCT[key] === account.id); if (MASK[id]) account.mask = MASK[id]; }
  return read;
}

// `seen`: from when the bank lists the 100, `off`: from when it is no spending, `read`: one more read before the save, `known`: before that the older
// version runs. A bank read without the accounts' last digits stands for it: it goes on counting the bank's own move.
const FIRST = ['2027-01-01', 12], SAVE = ['2027-01-02', 1], EARLY = ['2026-12-28', 9], EVENING = ['2027-01-01', 18], NEXT = ['2027-01-02', 12], CASES = [
  ['it stopped being spending after the save', { seen: EARLY, off: NEXT, record: 1180 }],
  ['it came after the first read, and stopped after the save', { seen: EVENING, off: NEXT, read: ['2027-01-01', 19], record: 1180 }],
  ['it came after the first read and stopped after the save, and no read of the server ever saw it', { seen: EVENING, off: NEXT, record: 1180 }],
  ['money back filed otherwise before the save, and no read between', { back: ['2027-01-01', 20], seen: EARLY, record: 1280 }],
  ['it came after the save and stopped later: nothing of it was in the record', { seen: ['2027-01-03', 18], off: ['2027-01-05', 9], record: 1280 }],
  ['the older version read the period, this one reads and saves it', { seen: EARLY, off: EARLY, known: ['2027-01-01', 18], read: ['2027-01-01', 19], record: 1280 }],
  // 100 come back for the groceries instead, first seen on the evening of January 1, and are filed as a transfer on January 4: 1,280 + 100 = 1,380.
  ['money back that a read had before the save and after it, filed otherwise later', { back: ['2027-01-04', 9], read: ['2027-01-01', 19], record: 1380 }],
  // Filed so before any read after the save. The refresh saved from a read of the server, which had it. The timer reads for itself: no read of the
  // server proves that its save had it, so the page is 100 too low, as before. Never too high.
  ['money back filed otherwise before the first read after the save', { back: NEXT, record: 1380, lessByTimer: 100 }],
  // Split in Lunch Money on January 1 at 14:00 and 40 of it named a card payment: 60 stay spending, and the 40 come off as sent beyond the purchases.
  // After the save the split is undone and the whole 100 named so. One part was in the save, so the purchase stays in full: 40 too low, not 30 too high.
  ...[0, 1].map(order => [`split before the save and put together after it, the payment as part ${order + 1}`, { split: order, read: ['2027-01-01', 19], record: 1180, less: 40 }]),
  // #2787 blocker 1: the timer's first following read sees the $100 in a different category.
  // No new purchase until the late $30; the immutable close is $1,180.
  ...['Household', 'Transfer', 'split'].map(refile => ['first read after save: ' + refile + ' then restored', { refile, record:1180 }]),
  ['the older version saved it', { seen: EARLY, off: EARLY, known: ['2027-01-03', 0], record: 1180 }],
];
function splitRows(order) {
  const whole = more => ({ id: 8500, acct: 'chequing-a', date: '2026-12-28', cents: 10000, cat: null, payee: 'Invented other', ...more }), split = at('2027-01-01', 14), undone = at(...NEXT);
  const named = { cat: 'Transfer', payee: 'AB777 TFR-TO C/C', notes: 'card payment: Travel Visa' }, parts = [{ cents: 6000 }, { cents: 4000, ...named }];
  return [whole({ from: at(...EARLY), until: split }), ...(order ? parts : parts.reverse()).map((part, i) => whole({ ...part, id: 8501 + i, raw: { split_parent_id: 8500 }, from: split, until: undone })), whole({ ...named, from: undone })];
}
function refiling(kind) {
  const changed = at('2027-01-02', 8), restored = at('2027-01-04', 8);
  const own = { id: 8500, acct:'chequing-b', date:'2026-12-28', cents:10000, cat:'Groceries', payee:'Invented grocer' };
  const middle = kind === 'split'
    ? [{...own,id:8501,cents:6000,raw:{split_parent_id:8500}}, {...own,id:8502,cents:4000,cat:'Transfer',raw:{split_parent_id:8500}}]
    : [{...own,cat:kind}];
  return [{...own,from:at(...EVENING),until:changed}, ...middle.map(item=>({...item,from:changed,until:restored})), {...own,from:restored}];
}
function moneyBack(filed, from) {
  const own = { id: 8300, acct: 'chequing-b', date: '2026-12-29', cents: -10000, payee: 'Invented Grocer' };
  return [{ ...own, cat: 'Groceries', from, until: filed }, { ...own, cat: 'Transfer', from: filed }];
}
(async () => {
  await driver.ready;
  const log = console.log; console.log = console.error = () => {};
  await driver.session().refresh(H.canonical(), H.iso(at('2026-10-01', 9)), H.snapshot(rowsFor({ rows: () => [] }), at('2026-10-01', 8)), 'ok', false);
  let failed = 0;
  for (const [name, play] of CASES) for (const saver of ['the timer', 'the refresh']) for (const restart of play.known ? [true] : [false, true]) {
    const title = `${name}, by ${saver}${restart ? ', a new start after it' : ''}`;
    if (process.argv[2] && !title.includes(process.argv[2])) continue;
    try {
      const session = driver.session(), side = (id, acct, cents, oname, from) => ({ id, acct, date: '2026-12-28', cents, cat: null, payee: 'Invented transfer', oname, plaid: 'X' + id, from });
      const rows = [...[OPENING, '2026-12-04', B, JAN].map(date => row('chequing-a', date, -200000, { cat: 'Payroll', payee: 'Invented Employer', from: at(date, 2) })),
        ...['2026-11-24', '2026-12-24'].map(date => row('chequing-a', date, 12000, { cat: 'Utilities', payee: 'Invented Waste Collection', raw: { recurring_id: 7001 } })),
        row('chequing-b', '2026-12-20', 54000), row('travelvisa', '2026-12-22', 6000), ...toCard(6000, '2026-12-31'),
        row('chequing-b', '2026-12-29', 3000, { cat: null, payee: 'Invented late shop', from: at('2027-01-05', 8) })].map((item, i) => ({ id: 7000 + i, cat: 'Groceries', payee: 'Invented Grocer', ...item }))
        .concat(play.refile ? refiling(play.refile) : Number.isInteger(play.split) ? splitRows(play.split) : play.back ? moneyBack(at(...play.back), at(...(play.seen || EVENING))) : [side(8100, 'chequing-b', 10000, 'PTS TO: 0045612' + MASK.savings, at(...play.seen)), side(8101, 'savings', -10000, 'PTS FRM: 0045612' + MASK['chequing-b'], at(...play.off))]);
      const read = time => { const own = bank(rows, time - 60000); if (play.known && time < at(...play.known)) for (const account of own.accounts) delete account.mask; return own; };
      const look = async (when, save) => { const time = at(...when), { data } = await session.refresh(december(), H.iso(time), read(time), 'ok', save); return data; };
      await look(FIRST, false);
      if (play.known && at(...play.known) <= at(...SAVE)) session.restart();
      if (play.read) await look(play.read, false);
      if (saver === 'the timer') await session.timed(december(), H.iso(at(...SAVE)), read(at(...SAVE)), { start: B, end: '2026-12-31' }); else await look(SAVE, true);
      if (restart) session.restart();
      const archiveBytes = () => session.rows.filter(item => {
        const c = JSON.parse(item.record).content;
        return c.kind === 'closing' && c.period.start === B;
      }).map(item => item.record);
      const before = archiveBytes();
      if (play.refile) await look(['2027-01-03',12], true);
      for (const [when, late] of [[['2027-01-' + (play.refile ? '04' : '03'), 12], 0], [['2027-01-06', 12], 30]]) {
        const { view } = await shown(await look(when, true), B);
        assert.deepEqual(closes(session, B), [play.record], when[0] + ', the record');
        if (play.refile) assert.deepEqual(archiveBytes(), before, 'saved record bytes unchanged');
        assert.equal(view.stackSummary.surplus.amount, play.record - (play.less || 0) - (saver === 'the timer' && play.lessByTimer || 0) - late, when[0] + ', the page');
      }
      log('ok - ' + title);
    } catch (error) { failed++; log('NOT OK - ' + title + '\n  ' + String(error.message).replace(/\n/g, '\n  ')); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})();
