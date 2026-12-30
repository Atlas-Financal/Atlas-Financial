'use strict';
/* A card minimum paid two periods early, inside a period that an older build saved without a Surplus figure: the open period leaves it out
 * only when that period's payday transfer is proven, both sides posted, on the payday or up to three days after it. Without that proof
 * the saved close still counts as having taken nothing, so the open period holds the minimum: too low, never too high.
 * A close with a Surplus figure of its own is read as before. Every close goes through the store's own append. Everything invented:
 * paydays Sep 25, Oct 9, Oct 23 and Nov 6, every period starts at 850 (pay 1,000, 150 spent), a minimum of 40 due every 10th, statement on the 12th.
 *   Two of 40 leave on Oct 10 and Oct 14: Oct 9 to 22 is 850 - 80 = 770, Oct 23 to Nov 5 is 850, and Nov 6 to 19 is 850, its minimum was the
 *   40 of Oct 14. After it: Nov 20 to Dec 3 is 850, Dec 4 to 17 is 850 - 40 = 810.
 * `node test/test-early-minimum-old-close.js [part of a name]` */
const assert = require('node:assert/strict'), History = require('../scripts/private-period-history'), Pg = require('../scripts/private-period-history-postgres');
const { PAY, input, views, surplus, sent, returned } = require('./test-card-line-repays-purchases');
const named = statement => `card payment: Travel Visa\nminimum: TD Travel Visa, ${statement} statement`;
const OCTOBER = sent('2026-10-10', 40, named('2026-09-12')), NOVEMBER = sent('2026-10-14', 40, named('2026-10-12')), BOTH = [...OCTOBER, ...NOVEMBER];
const move = (date, amount, more) => [{ account: 'chequing-a', amount, date, category: 'Transfer', payee: 'AB987 TFR-TO 7000001', ...more },
  { account: 'savings', amount: -amount, date, category: 'Transfer', payee: 'AB987 TFR-FR 7000002', ...more }];
const swept = move('2026-10-23', 770);
const monthly = w => { const { date, statementOccurrences, ...row } = w.obligations[0]; w.obligations = [{ ...row, frequency: 'monthly', day: 10, firstDue: '2026-10-10' }]; };
const house = (rows, down = true) => ({ down, minimum: 40, bill: 0, edit: monthly, rows });
// One period saved on the payday after it, beside what the store holds already.
const close = (day, world, earlierCloses = []) => History.captureClosing({ ...input(day, world), periods: [], earlierCloses }, { now: () => new Date(day + 'T17:00:00Z') });
// What an older build saved: no Surplus, no transfer date, no card field; and the same for the two periods before.
function older(capture, start = capture.content.period.start, end = capture.content.period.end) {
  const c = structuredClone(capture), p = c.content.publication;
  delete p.closeStackSurplus; delete p.paydayTransferDate; delete p.predictedEndingBalanceTerms?.manualCardPaymentBeyondMinimum;
  if (end !== c.content.period.end) { Object.assign(c.content.period, { start, end }); Object.assign(p, { start, end }); c.content.cutoff.end = end; delete c.content.periodBankBalances; }
  c.content.engine.commit = 'f'.repeat(40); // a copy has no receipt for its engine commit, so it gets one no invented id is a piece of
  c.captureId = History.contract.digest({ schema: c.schema, capturedAt: c.capturedAt, content: c.content });
  return c;
}
const three = capture => [older(capture, '2026-09-11', '2026-09-24'), older(capture, '2026-09-25', '2026-10-08'), older(capture)];
// The store itself over an invented session, and what it gives back.
async function saved(records) {
  const rows = [], client = { async query(sql, v = []) {
    if (sql.includes('advisory_xact_lock')) return { command: 'SELECT', rows: [{ locked: true }] };
    if (sql.startsWith('SELECT sequence')) return { command: 'SELECT', rows: structuredClone(rows) };
    if (sql.startsWith('INSERT')) { rows.push({ sequence: v[0], revision_id: v[1], record: v[2] }); return { command: 'INSERT', rowCount: 1, rows: [] }; }
    return { command: sql, rows: [] };
  } };
  const store = Pg.createPeriodHistoryPostgresStore({ client });
  for (const candidate of records) assert.equal((await store.append({ enabled: true, candidate })).status, 'appended');
  return rows.map(r => JSON.parse(r.record));
}
const OPEN = [PAY[3], '2026-11-20', '2026-12-04'], page = (world, closes) => { const list = views('2026-11-07', world, closes); return [PAY[1], PAY[2], ...OPEN].map(start => surplus(list, start)); };
const FREE = [850, 850, 810], HELD = [810, 850, 810];

const tests = {};
// The open period and the two after it, by hand, in the four histories: no closes, three old, the last period saved beside them, only that one.
for (const [name, rows, finished, by, down] of [
  ['the transfer posted on the payday', [...BOTH, ...swept], [770, 850], FREE],
  ['the transfer posted three days later', [...BOTH, ...move('2026-10-26', 770)], [770, 850], FREE],
  ['an everyday card', [...BOTH, ...swept], [770, 850], FREE, false],
  ['the notes name only the card', [...sent('2026-10-10', 40), ...sent('2026-10-14', 40), ...swept], [770, 850], FREE],
  ['the last period has its own posted transfer', [...BOTH, ...swept, ...move('2026-11-06', 850)], [770, 850], FREE],
  ['the second one left in the last period', [...OCTOBER, ...sent('2026-10-27', 40, named('2026-10-12')), ...move('2026-10-23', 810)], [810, 810], FREE],
  ['the second one came back: still due', [...BOTH, ...returned('2026-10-19', 40), ...move('2026-10-23', 810)], [810, 850], HELD],
  ['the second one was never paid: still due', [...OCTOBER, ...move('2026-10-23', 810)], [810, 850], HELD],
]) tests[name] = async () => {
  const world = house(rows, down), old = three(close(PAY[2], world)), last = close(PAY[3], world, await saved(old)), alone = close(PAY[3], world);
  for (const record of [last, alone]) assert.equal(record.content.publication.closeStackSurplus.amount, finished[1], 'the last period is saved by hand');
  const got = {};
  for (const [history, records] of Object.entries({ none: [], 'three old': old, 'three old and the last': [...old, last], 'only the last': [alone] })) got[history] = page(world, await saved(records));
  for (const [history, figures] of Object.entries(got)) assert.deepEqual(figures, [...finished, ...by], history);
};
// No proof: the old close still counts as 0, and without saved closes nothing changes.
for (const [name, rows] of [
  ['no transfer', []],
  ['a transfer four days later', move('2026-10-27', 770)],
  ['a transfer still pending', move('2026-10-23', 770, { pending: true })],
  ['only the side that left', swept.slice(0, 1)],
  ['two receipts for one transfer', [...swept, swept[1]]],
  ['a transfer before the payment', move('2026-10-13', 770)],
]) tests['not proven: ' + name] = async () => {
  const world = house([...BOTH, ...rows]), old = three(close(PAY[2], world));
  assert.deepEqual(page(world, await saved(old)).slice(2), HELD, 'three old');
  assert.deepEqual(page(world).slice(2), FREE, 'none');
};
tests['a close with a Surplus of its own is read as before, proven transfer or not'] = async () => {
  const world = house([...BOTH, ...swept]), before = close(PAY[2], house(OCTOBER)); // saved before the 40 of Oct 14 was in the bank's list
  assert.equal(before.content.publication.closeStackSurplus.amount, 810);
  assert.deepEqual(page(world, await saved([before])).slice(2), HELD);
};

(async () => {
  let bad = 0; const only = process.argv[2] || '';
  for (const [name, run] of Object.entries(tests).filter(([name]) => name.includes(only))) {
    try { await run(); console.log('ok', name); } catch (error) { bad += 1; console.log('not ok', name, '\n   ', error.message.slice(0, 700)); }
  }
  process.exit(bad ? 1 : 0);
})();
