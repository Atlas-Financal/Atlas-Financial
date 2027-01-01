'use strict';
/* Interest a card charged in an earlier period is repaid without coming off again only where that period's saved close proves that it came off
 * there. The close names no card: it keeps one total of what all cards together took beyond their minimums. So it proves the interest of one card
 * only where no other card can have made that total. A later correction of the close does not repeat the total and does not hide it either.
 * Invented household (test/lib/cards-one-rule/household.js), the real refresh and both savers. By hand, with 800 for a period with nothing else:
 *   alone on its card: interest 200 on Dec 10, 90 of it paid on Dec 12: 600, and 110 is still open. 300 paid on Dec 29 against a minimum of 300: the
 *     110 came off already, 190 comes off: 610. Saved by a program that took interest and payment both (the total says 290): the same 610.
 *   two cards: interest 37 on card A that the close never took, and 37 beyond on card B, which it did (the total says 37). 37 paid to A on Dec 29
 *     against a minimum of 37: nothing proves that it came off, so it comes off: 763.
 *   where the close took 74, that is all both cards had to take: neither was left out, so the interest is proved without a name: 800. */
const assert = require('node:assert/strict'), h = require('./lib/cards-one-rule/household'), History = require('../scripts/private-period-history');
const { D, C, NOTE_D } = h.cards, { digest, canonical } = History.contract, BILLS = 'chequing-a';
const BEFORE = { start: '2026-12-04', end: '2026-12-17' }, PERIOD = { start: '2026-12-18', end: '2026-12-31' }, NEXT = { start: '2027-01-01', end: '2027-01-14' };
const interest = (card, date, amount) => ({ acct: card, date, amount, payee: 'INTEREST CHARGES', cat: 'Fees' });
const paid = (card, date, amount) => [{ acct: BILLS, date, amount, payee: 'TV123 TFR-TO C/C', cat: 'Transfer', notes: card === D ? NOTE_D : 'card payment: ' + card },
  { acct: card, date, amount: -amount, payee: 'PAYMENT - THANK YOU', cat: 'Transfer' }];
// The saved archive as an older program, or a later correction, would have left it: every record in its chain again.
function rewrite(rows, change) {
  const records = change(rows.map(row => JSON.parse(row.record)));
  const renamed = new Map();
  let previous = null;
  rows.splice(0, rows.length, ...records.map((record, i) => {
    const { revisionId, ...body } = { ...record, sequence: i + 1, previousRevision: previous };
    if (body.baselineRevision) body.baselineRevision = renamed.get(body.baselineRevision);
    previous = digest(body); renamed.set(revisionId, previous);
    return { sequence: i + 1, revision_id: previous, record: canonical({ ...body, revisionId: previous }) };
  }));
}
const isClose = record => record.content.kind === 'closing' && record.content.period.start === BEFORE.start;
// The total beyond the minimums is `total`, and the Surplus moves with it.
const olderClose = (total, took) => records => records.map(record => { if (!isClose(record)) return record;
  const { publication } = record.content, terms = publication.predictedEndingBalanceTerms, moved = took - total;
  assert.equal(terms.manualCardPaymentBeyondMinimum, took, 'the close says one total for all cards');
  for (const [at, key] of [[terms, 'balanceAfterDeductions'], [publication, 'balanceAfterDeductions'], [publication, 'afterHouseholdBudget'], [publication.closeStackSurplus, 'amount']]) at[key] += moved;
  terms.manualCardPaymentBeyondMinimum = total;
  return record; });
const correction = records => { const close = structuredClone(records.find(isClose)), { publication } = close.content;
  Object.assign(close.content, { kind: 'actual-correction', reason: History.PAYDAY_TRANSFER_CORRECTION });
  Object.assign(publication, { predictedEndingBalanceTerms: null, balanceAfterDeductions: 555, afterHouseholdBudget: 555, balanceAfterDeductionsTrust: 'calculated', paydayTransferDate: '2026-12-18' });
  delete publication.closeStackSurplus; delete close.content.periodBankBalances;
  return [...records, close]; };
const alone = [interest(D, '2026-12-10', 200), ...paid(D, '2026-12-12', 90), ...paid(D, '2026-12-29', 300)];
const two = [interest(D, '2026-12-10', 37), ...paid(C, '2026-12-12', 37), ...paid(D, '2026-12-29', 37)];
const CASES = [
  ['one card can have made the total', alone, 300, null, 600, 610],
  ['the same with a correction above the close', alone, 300, correction, 600, 610],
  ['the same, saved by a program that took the payment as well', alone, 300, olderClose(290, 200), 510, 610],
  ['two cards took 74, all there was to take', two, 37, null, 726, 800],
  ['two cards can have made the 37, and the interest never came off', two, 37, olderClose(37, 74), 763, 763],
  ['the same with a correction above the close', two, 37, records => correction(olderClose(37, 74)(records)), 763, 763],
  ['alone on its card, and the total is smaller than its interest', alone, 300, olderClose(110, 200), 690, 500],
];
(async () => {
  const wanted = process.argv[2] || '', { driver, closes, surplus } = h;
  await driver.ready;
  for (const [name, rows, minimum, change, before, hand] of CASES.filter(([name]) => name.includes(wanted))) {
    const options = { plan: [200, 0], minimums: [[D, 30, minimum]] }, all = [...h.PAYS, ...h.FOOD, ...rows];
    const step = (day, hour) => [h.household(options), h.at(day, hour).toISOString(), h.snapshot(all, day, hour, options)];
    const timer = driver.session(), press = driver.session(), both = [timer, press];
    for (const server of both) await server.refresh(...step('2026-12-17', 12), 'ok', false);
    await timer.timed(...step('2026-12-18', 0), BEFORE); await press.refresh(...step('2026-12-18', 1));
    if (change) for (const server of both) rewrite(server.rows, change);
    for (const server of both) server.restart();
    assert.deepEqual(both.map(server => closes(server, BEFORE)), [[before], [before]], name + ': the earlier close');
    const running = [];
    for (const server of both) running.push(surplus((await server.refresh(...step('2026-12-31', 12))).data, PERIOD.start));
    assert.deepEqual(running, [hand, hand], name + ': running');
    await timer.timed(...step('2027-01-01', 0), PERIOD);
    const page = (await press.refresh(...step('2027-01-01', 1))).data;
    assert.deepEqual([surplus(page, PERIOD.start), closes(timer, PERIOD), closes(press, PERIOD)], [hand, [hand], [hand]], name + ': finished, on the page and in both saves');
    assert.equal(surplus(page, NEXT.start), 800, name + ': the period after it');
    console.log('  PASS  ' + name);
  }
  // #2525: 120 bought and counted in the earlier period, a minimum of 60 due Dec 30. What was paid before (Dec 11) and on payday (Dec 18) with the plain
  // note repays those 120, so nothing of it comes off again, and all of it counts toward the 60: 800 less only what is still open of the minimum. A
  // finished period holds nothing: 800. Where part of a planned minimum stays open the finished period gets no complete close, as before.
  for (const [before, now, running] of [[40, 0, 780], [40, 10, 790], [40, 20, 800], [40, 35, 800], [25, 35, 800], [41, 35, 800], [0, 35, 775]].filter(([a, b]) => ('minimum ' + a + ' ' + b).includes(wanted))) {
    const rows = [{ acct: D, date: '2026-12-10', amount: 120, payee: 'Invented Market', cat: 'Groceries' }, ...(before ? paid(D, '2026-12-11', before) : []), ...(now ? paid(D, '2026-12-18', now) : [])];
    const got = await h.play(rows, { plan: [200, 0], minimums: [[D, 30, 60]], restart: true }), label = before + ' before and ' + now + ' now of a minimum of 60';
    assert.deepEqual([got.before, got.running], [680, running], label + ': the earlier close, and running on the page of both servers');
    if (running === 800) assert.equal(got.finished, 800, label + ': finished, on the page and in both saves');
    console.log('  PASS  ' + label);
  }
  // A planned minimum of 60 nobody tried to pay, on payday, before anything is saved: December lets go of it, January holds it from its first day on
  // (RULE.md 7): 800 - 60 = 740. It was held in neither until the save.
  if ('unsaved'.includes(wanted)) {
    const options = { plan: [200, 0], minimums: [[D, 30, 60]] }, all = [...h.PAYS, ...h.FOOD], server = driver.session();
    const step = day => [h.household(options), h.at(day, 12).toISOString(), h.snapshot(all, day, 12, options)];
    for (const day of ['2026-12-30', '2026-12-31']) await server.refresh(...step(day), 'ok', false); // a process's first reading can be dropped
    assert.equal(surplus((await server.refresh(...step('2027-01-01'), 'ok', false)).data, NEXT.start), 740, 'an unpaid planned minimum before its period is saved');
    console.log('  PASS  an unpaid planned minimum goes on before its period is saved');
  }
  // #2605: a bill the card showed on Dec 17 and Bills counts on Dec 19, proved paid; a minimum of 60 on that card. The minimum lies inside the bill
  // that stands on the card's list (RULE.md 6: the larger, never both): 1,000 - 200 - 100 = 700 and with a bill of 120 680, not 60 less.
  for (const amount of [100, 120]) {
    const options = { plan: [200, 0], minimums: [[D, 30, 60]], bills: [{ id: 'stream', label: 'Invented Streaming', payee: 'Invented Streaming', day: 19, frequency: 'monthly', confidence: 'confirmed', payingAccount: D, amount }] };
    const all = [...h.PAYS, ...h.FOOD, { acct: D, date: '2026-12-17', amount, payee: 'Invented Streaming', cat: 'Phone' }], server = driver.session();
    const step = day => [h.household(options), h.at(day, 12).toISOString(), h.snapshot(all, day, 12, options)];
    await server.refresh(...step('2026-12-21'), 'ok', false);
    const { data } = await server.refresh(...step('2026-12-22'), 'ok', false), packet = data.liveOverlay.currentPeriodActuals, tx = packet.transactions.find(row => row.date === '2026-12-17');
    tx.representedBill = true; packet.representedActuals.push({ id: 'stream', date: '2026-12-19', actual: amount, postedOn: tx.date, transactionId: tx.id });
    assert.equal(surplus(data, PERIOD.start), 800 - amount, 'a bill of ' + amount + ' the card showed before payday holds its minimum');
    console.log('  PASS  a bill of ' + amount + ' charged before payday, its minimum inside it');
  }
  console.log('PASS interest is proved by card, from a close that keeps one total');
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(() => { h.driver.close(); setTimeout(() => process.exit(), 50); });
