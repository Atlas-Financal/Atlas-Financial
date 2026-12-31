'use strict';
/* A card payment that is still pending when its pay period ends (#2848 with the one card rule). The walk of the rule holds it, and the minimum it
 * stands for, in the ended period until the bank has decided it, once; the running period takes nothing of it. Played through the real refresh and
 * both savers, day by day, in an invented household. By hand: pay 1,000, groceries 200 (planned 200): 800 with nothing else.
 *   line of credit, minimum 290 due Dec 31, 310 sent that day: 1,000 - 200 - 310 = 490.
 *   dated Jan 2 by the bank: December keeps the 290 it stood for, 510; January takes the 20 beyond, 780. Together 1,290, as when it posts in time.
 *   proved gone: December 800, the 290 rolls into January once, 510.
 *   an ordinary card, 80 bought (inside the 200), minimum 25, 100 sent: the 100 repays the 80, 20 comes off; its minimum lies inside the 80.
 * `node test/test-card-rule-pending-over-payday.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path'), { spawn } = require('node:child_process');
process.env.REFRESH_HOUSEHOLD_START = '2026-12-04';
const D31 = '2026-12-31', J = day => '2027-01-' + String(day).padStart(2, '0');
const LOC = { cents: 31000, notes: 'card payment: HELOC', payee: 'AB987 TFR-TO ACCT', cat: 'Transfer' };
const VISA = { cents: 10000, notes: 'card payment: Travel Visa', payee: 'TR124 TFR-TO C/C', cat: 'Credit Card Payment' };
const loc = { heloc: 290 }, visa = { travelvisa: 25 }, both = { ...loc, ...visa };
/* sent: the payments pending on Dec 31 (`acct` pays). fate: what the bank says of them from Jan 2 on. `bought` on the card in December.
 * hand: Dec 31 running; the ended period while it waits, and once decided; the running one while it waits, and once decided. */
const CASES = {
  'still pending': { sent: [LOC], minimums: loc, fate: 'open', hand: [490, 490, 490, 800, 800], saved: false },
  'posts, same row': { sent: [LOC], minimums: loc, fate: 'same', hand: [490, 490, 490, 800, 800] },
  'posts, linked row with the old date': { sent: [LOC], minimums: loc, fate: 'old-linked', hand: [490, 490, 490, 800, 800] },
  'posts, new row with the old date': { sent: [LOC], minimums: loc, fate: 'old', hand: [490, 490, 490, 800, 800] },
  'posts, linked row dated in the next period': { sent: [LOC], minimums: loc, fate: 'next-linked', hand: [490, 490, 510, 800, 780] },
  'posts, new row dated in the next period': { sent: [LOC], minimums: loc, fate: 'next', hand: [490, 490, 510, 800, 780] },
  'gone': { sent: [LOC], minimums: loc, fate: 'gone', hand: [490, 490, 800, 800, 510] },
  // The same with a minimum that is only planned, and one of another card that nobody tried to pay: that one is January's from the first day.
  'planned minimum, gone': { sent: [LOC], minimums: loc, planned: true, fate: 'gone', hand: [490, 490, 800, 800, 510] },
  'planned minimum, dated in the next period': { sent: [LOC], minimums: loc, planned: true, fate: 'next', hand: [490, 490, 510, 800, 780] },
  // The plan asks 320 from January 1. December's own minimum stays 290, while it waits, once it is saved and in what it hands on.
  'the minimum changes on payday, dated in the next period': { sent: [LOC], minimums: loc, planned: true, changes: 320, fate: 'next', hand: [490, 490, 510, 800, 780] },
  'the minimum changes on payday, gone': { sent: [LOC], minimums: loc, planned: true, changes: 320, fate: 'gone', hand: [490, 490, 800, 800, 510] },
  'planned minimum nobody paid beside it': { sent: [LOC], minimums: { ...loc, cashback: 25 }, planned: true, fate: 'open', hand: [465, 490, 490, 775, 775], saved: false, unpaid: 25 },
  'beside an ordinary card, both post in time': { sent: [LOC, VISA], minimums: both, bought: 8000, fate: 'same', hand: [470, 470, 470, 800, 800] },
  'beside an ordinary card, both dated in the next period': { sent: [LOC, VISA], minimums: both, bought: 8000, fate: 'next-linked', hand: [470, 470, 510, 800, 760] },
  // 1,000 - 200 - 40 - 20: the 20 beyond both.
  'two payments to one card at once': { sent: [{ ...VISA, cents: 4000 }, { ...VISA, cents: 2000 }], minimums: visa, fate: 'same', hand: [740, 740, 740, 800, 800] },
  // December keeps the 25; January takes the other 35.
  'two payments to one card, both dated in the next period': { sent: [{ ...VISA, cents: 4000 }, { ...VISA, cents: 2000 }], minimums: visa, fate: 'next', hand: [740, 740, 775, 800, 765] },
  // 30 of a minimum of 50: the 30 is held where it left, the 20 nobody sent rolls.
  'covers only part of its minimum': { sent: [{ ...VISA, cents: 3000 }], minimums: { travelvisa: 50 }, fate: 'open', hand: [750, 770, 770, 780, 780], saved: false },
  'covers only part of its minimum, dated in the next period': { sent: [{ ...VISA, cents: 3000 }], minimums: { travelvisa: 50 }, fate: 'next-linked', hand: [750, 770, 770, 780, 780] },
  // An equal minimum of another card, which nobody paid, rolls as well: December keeps only the 25 the 100 stood for, January takes 75 and holds 25.
  'beside an equal minimum nobody paid': { sent: [VISA], minimums: { travelvisa: 25, cashback: 25 }, fate: 'next-linked', hand: [675, 700, 775, 775, 700], unpaid: 25 },
  'stands for no minimum': { sent: [VISA], minimums: {}, fate: 'next-linked', hand: [700, 700, 800, 800, 700] },
  'stands for no minimum, gone': { sent: [VISA], minimums: {}, fate: 'gone', hand: [700, 700, 800, 800, 800] },
  'only repays purchases of the period': { sent: [{ ...VISA, cents: 8000 }], minimums: visa, bought: 8000, fate: 'next-linked', hand: [800, 800, 800, 800, 800] },
  // Weekly pays 40 on a minimum of 25: the 25 comes off, what is beyond takes nothing (sentence 4). A running period reads Weekly once it has posted.
  'Weekly pays it': { sent: [{ ...VISA, cents: 4000, acct: 'chequing-b' }], minimums: visa, fate: 'same', hand: [775, 775, 775, 800, 800] },
  // Nobody names the card: whole, once, and it meets no minimum (sentence 9). The running period takes it once it has posted, as before; the ended
  // one holds it from payday on. The minimum of 25 is unpaid: December lets go of it, January holds it. (Once it
  // has posted, that minimum may be what it paid: such a period is not saved by itself, which is older than this test.)
  'a payment nobody names': { sent: [{ ...VISA, notes: undefined }], minimums: visa, fate: 'open', hand: [775, 700, 700, 775, 775], saved: false },
};
const wanted = process.argv[2];
if (process.argv[3] !== 'one') {
  // Three households at a time.
  const names = Object.keys(CASES).flatMap(name => [name]).filter(name => name.includes(wanted || '')), failed = [];
  assert.ok(names.length, 'no such case');
  const next = () => { const name = names.shift(); if (!name) return Promise.resolve();
    return new Promise(done => spawn(process.execPath, [...process.execArgv, __filename, name, 'one'], { stdio: 'inherit' }).on('exit', code => { if (code) failed.push(name); done(); })).then(next); };
  const lanes = Number(process.env.LANES) || 1;
  Promise.all(Array.from({ length: lanes }, next)).then(() => { console.log(failed.length ? 'FAILED: ' + failed.join('; ') : 'PASS a card payment pending over payday is held once, where it left'); process.exitCode = failed.length ? 1 : 0; });
} else play(wanted, CASES[wanted]).catch(error => { console.error('  FAIL  ' + wanted + '\n' + error.message); process.exitCode = 1; }).finally(() => setTimeout(() => process.exit(), 50));

async function play(name, { sent, minimums, fate, bought = 0, hand, saved = true, planned = false, changes, unpaid: open }) {
  const root = path.join(__dirname, '..'), H = require('./lib/refresh-household/house');
  const at = (day, hour) => Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000;
  const driver = require('./lib/refresh-household/driver')(root, { identity: structuredClone(H.identity) });
  driver.setMap(structuredClone(H.accountMap));
  const BEFORE = { start: '2026-12-04', end: '2026-12-17' }, OLD = { start: '2026-12-18', end: D31 }, NEW = { start: J(1), end: J(14) };
  const canonical = () => {
    const data = H.canonical(), plan = data.plan;
    plan.income = [{ ...plan.income[0], amount: 1000 }]; plan.bills = []; plan.commitments = []; plan.savingsEarmarks.pools[0].goalRefs = [];
    plan.budget.categories = [{ ...plan.budget.categories[0], plannedPayday: 200 }];
    plan.obligations = Object.entries(minimums).map(([debtId, amount]) => ({ id: debtId + '-min', label: debtId + ' minimum', debtId, effect: 'payment', frequency: 'monthly', day: 31, amount,
      confidence: 'confirmed', payingAccount: 'chequing-a', ...(changes ? { amount: changes, amountSchedule: [{ from: BEFORE.start, until: NEW.start, amount }] } : {}), ...(planned ? {} : { statementOccurrences: [{ scheduledDate: D31, dueDate: D31, minimum: amount, currency: 'cad', confidence: 'confirmed' }] }) }));
    return data;
  };
  let id = 950000;
  const row = (acct, date, cents, more = {}) => ({ id: ++id, acct, date, cents, from: at(date, 7), cat: 'Groceries', payee: 'Invented Grocer', ...more });
  const rows = [BEFORE.start, OLD.start, NEW.start, J(15)].flatMap(day => [row('chequing-a', day, -100000, { cat: 'Payroll', payee: 'Invented Employer' }),
    row('chequing-b', day, 20000 - (day === OLD.start ? bought : 0))]);
  if (bought) rows.push(row('travelvisa', '2026-12-29', bought));
  const known = at(J(2), 9), linked = /linked/.test(fate);
  for (const { cents, acct = 'chequing-a', ...rest } of sent) {
    const hold = row(acct, D31, cents, { ...rest, pending: true, from: at(D31, 8), plaid: 'hold-' + id, ...(fate === 'open' ? {} : { until: known }) });
    rows.push(hold);
    if (fate === 'same') rows.push({ ...hold, pending: false, from: known, until: undefined });
    else if (!['open', 'gone'].includes(fate)) rows.push(row(acct, fate.startsWith('next') ? J(2) : D31, cents, { ...rest, from: known, plaid: 'post-' + id, ...(linked ? { pplaid: hold.plaid } : {}) }));
  }
  const step = (day, hour) => [canonical(), H.iso(at(day, hour)), H.snapshot(rows, at(day, hour) - 600000)];
  const surplus = (data, period) => driver.advise(data).payPeriodViews.find(view => view.start === period.start)?.stackSummary?.surplus?.amount ?? null;
  const closes = (server, period) => server.rows.map(item => JSON.parse(item.record).content).filter(item => item.kind === 'closing' && item.period.start === period.start);
  await driver.ready;
  const [timer, press] = [driver.session(), driver.session()], [running, waits, decided, nextWaits, nextDecided] = hand;
  for (const server of [timer, press]) await server.refresh(...step(BEFORE.end, 12), 'ok', false);
  await timer.timed(...step(OLD.start, 0.2), BEFORE);
  for (const server of [timer, press]) assert.equal(surplus((await server.refresh(...step(D31, 12), 'ok', server === press)).data, OLD), running, 'Dec 31, running');
  const alone = /old$|next$|gone/.test(fate) ? 8 : 3; // nothing links it: five delivered days
  let first = null;
  for (let day = 1; day <= alone + 1; day++) {
    const label = J(day) + ', ', done = fate !== 'open' && day >= (alone === 8 ? 7 : 2);
    if (day === 2 || day === 5) for (const server of [timer, press]) server.restart();
    await timer.timed(...step(J(day), 11.5), OLD);
    const pages = [(await timer.refresh(...step(J(day), 12), 'ok', false)).data, (await press.refresh(...step(J(day), 12.5))).data];
    for (const data of pages) {
      const ended = surplus(data, OLD), current = surplus(data, NEW), later = fate.startsWith('next') && day >= 2;
      if (day === 1 || done) assert.equal(ended, done ? decided : waits, label + 'the ended period');
      else assert.ok(ended === null || ended === waits || ended === decided, label + 'the ended period while the row is missing: its hold, its decision or a dash, not ' + ended);
      assert.equal(current, done || later ? nextDecided : nextWaits, label + 'the running period');
    }
    const kept = [timer, press].map(server => closes(server, OLD).map(item => [item.publication.closeStackSurplus?.amount, item.closingState]));
    if (!done || !saved) assert.deepEqual(kept, [[], []], label + 'not saved while it waits');
    else assert.deepEqual(kept, [[[decided, 'complete-at-capture']], [[decided, 'complete-at-capture']]], label + 'saved once, the same by both savers');
    const text = JSON.stringify([timer, press].map(server => server.rows.filter(item => JSON.parse(item.record).content.kind === 'closing').map(item => item.record)));
    if (done) { first ??= text; assert.equal(text, first, label + 'no saved record changes'); }
  }
  // The next period, finished: it holds nothing. What it still owes on a minimum it lets go of, and that rolls again.
  const unpaid = open ?? (fate === 'gone' ? Object.values(minimums).reduce((sum, cents) => sum + cents, 0) : name.includes('nobody names') ? 25 : name.startsWith('covers only part') ? 20 : 0);
  for (const server of [timer, press]) await server.refresh(...step(J(14), 12), 'ok', false);
  await timer.timed(...step(J(15), 0.2), NEW); await press.refresh(...step(J(15), 1));
  // One with a payment on the line of credit and no minimum of its own stays without a close, as before this test: nothing to compare there.
  if (!(sent.includes(LOC) && fate.startsWith('next'))) assert.deepEqual([timer, press].map(server => closes(server, NEW).map(item => item.publication.closeStackSurplus?.amount)),
    [[nextDecided + unpaid], [nextDecided + unpaid]], 'the next period, saved');
  driver.close();
  console.log('  PASS  ' + name);
}
