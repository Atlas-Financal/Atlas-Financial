'use strict';
/* A card minimum paid with both ledger lines ("card payment: <card>" and "minimum: <card>, <date> statement") closes its pay period
 * complete, as it does with the card line alone.
 * Invented world: pay 1,000 every second Friday, Budget 150, a minimum of 60 due Nov 30 (statement Nov 9). The period runs from
 * Nov 20 to Dec 3 and is saved on Dec 4. By hand, 1,000 - 150 = 850, less what left Bills for the card, at least the 60:
 *   60: 790.   100, or 60 and 40: 750.   40 and 20: 790.   40 before the payday and 60 after it: 790.
 *   60 in the period and 40 on Dec 4: 790; the 40 belongs to the next period.
 * An everyday card on which 80 was bought in the period: the payment is for the purchase and the minimum at once.
 *   60 paid: 850 - 60 - the 20 still to pay back = 770.   140 paid: 850 - 140 = 710.
 * Paid before the payday, wholly or partly: a payment comes off the period it left Bills in, once, so the period before (850 too, saved
 * on Nov 20) loses what left early, and this one only what left in it. Open, saved and reopened read the same.
 * If an older version saved that period and took less off, the rest comes off this one, and both writers save it so.
 * What is not proved to have left in this period is not taken off in it, and does not keep the close waiting.
 * `node test/test-statement-line-close.js` */
const test = require('node:test');
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres'), Live = require('../scripts/live-plan'), Forecast = require('../public/forecast');
const { world } = require('./fixtures/card-coverage-aggregate-world');

const PAYDAYS = ['2026-11-06', '2026-11-20', '2026-12-04'], DUE = '2026-11-30', EMPLOYER = 'Invented employer';
const CARD = { mbna: ['MBNA', 'Amazon Mastercard'], travelvisa: ['Travel Visa', 'TD Travel Visa'] };
const NOV = day => '2026-11-' + day;
const bank = (account, amount, date, kind, extra) => ({ account, amount, date, kind, extra });
const pay = (amount, date, extra) => ({ amount, date, extra });
function reading(card, rows, { payDown = true, lines = 'both', day = PAYDAYS[2], bills } = {}) {
  rows = rows.filter(row => row.date <= day);
  const [cardLine, name] = CARD[card];
  const notes = 'card payment: ' + cardLine + (lines === 'both' ? '\nminimum: ' + name + ', 2026-11-09 statement' : '');
  const transactions = PAYDAYS.filter(date => date <= day).flatMap(date => [['bills', -1000, date, 'cash', { payee: EMPLOYER, original_name: EMPLOYER, category_name: 'Payroll', is_income: true }],
    ['bills', 150, date, 'purchase']]).concat(rows.map(row => row.account ? [row.account, row.amount, row.date, row.kind, row.extra]
    : ['bills', row.amount, row.date, 'cash', { payee: 'AB123 TFR-TO C/C', original_name: 'AB123 TFR-TO C/C', category_name: 'Transfer', notes, ...row.extra }]))
    .map(([account, amount, date, kind, extra], i) => [account, amount, date, kind, { id: 60000 + i, ...extra }]);
  const x = world(transactions, { asOf: day, minimumDate: DUE, card, savingsOpening: 1000, windowStart: PAYDAYS[0],
    identity: { rules: [{ eventId: 'payroll', payeePattern: EMPLOYER, atlasAccountId: 'chequing-a', direction: 'credit' }], billPaymentPayees: [] },
    policy: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: payDown ? ['mbna', 'triangle', 'travelvisa'] : [],
      opening: { asOf: PAYDAYS[0], confirmed: true, currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] } } });
  const { plan, debts, meta } = x.data;
  meta.asOf = plan.opening.asOf = PAYDAYS[0];
  Object.assign(plan.income[0], { anchor: PAYDAYS[0], payeePattern: EMPLOYER });
  debts[0].statementCloseDay = 9;
  Object.assign(plan.obligations[0], { amount: 60, statementOccurrences: [{ scheduledDate: DUE, dueDate: DUE, minimum: 60, currency: 'cad', confidence: 'confirmed' }] });
  if (bills) plan.bills = structuredClone(bills);
  plan.startingCash.breakdown[0].value = 2000;
  x.payload.accounts[0].balance += 1500;
  for (const account of x.payload.accounts) account.last_fetch = account.plaid_last_successful_update = account.updated_at;
  if (card === 'mbna') { // no feed: its balance was typed once
    const typed = x.payload.accounts[3];
    delete typed.last_fetch; delete typed.plaid_last_successful_update;
    Object.assign(typed, { balance: 400, updated_at: PAYDAYS[0] + 'T17:00:00Z', balance_last_update: PAYDAYS[0] + 'T17:00:00Z' });
  }
  x.payload.categories = [{ id: 108, name: 'Payroll', is_income: true }];
  x.accountMap.scope = 'acceptance';
  return x;
}
const capture = x => History.captureClosing({ data: x.data, payload: x.payload, accountMap: x.accountMap, identity: x.identity, periods: [] },
  { now: () => new Date(x.payload.fetchedAt) });
// What the page shows as Surplus for the periods that start on Nov 6 and Nov 20, given the closes saved so far.
function shown(x, periodHistory) {
  const { data } = Live.fromObservation(x);
  const { payPeriodViews } = Forecast.recommend(data.plan, data.meta.asOf, { debts: data.debts, ...data.liveOverlay, periodHistory });
  return PAYDAYS.slice(0, 2).map(start => payPeriodViews.find(view => view.start === start)?.stackSummary?.surplus?.amount ?? null);
}
function close(card, rows, options) {
  const { sourceCompleteness, publication } = capture(reading(card, rows, options)).content;
  const { actual } = publication.budgetProgress.bills;
  return { saved: [sourceCompleteness.status, publication.closeStackSurplus?.amount ?? null, actual.amount], reasons: sourceCompleteness.reasons,
    left: (actual.evidence || []).flatMap(row => row.cashSentDates || []) };
}
const EARLY = [ // what left, then by hand: the period before the payday, the period the minimum is due in, and what proves the 60
  ['all of it before the payday', [pay(60, NOV(16))], 790, 850, [NOV(16)]],
  ['more than all of it before the payday', [pay(100, NOV(16))], 750, 850, [NOV(16)]],
  ['all of it before the payday and 40 more after it', [pay(60, NOV(16)), pay(40, NOV(24))], 790, 810, [NOV(16), NOV(24)]],
  ['40 before the payday and the other 20 after it', [pay(40, NOV(16)), pay(20, NOV(24))], 810, 830, [NOV(16), NOV(24)]],
  ['40 before the payday and 60 after it', [pay(40, NOV(16)), pay(60, NOV(24))], 810, 790, [NOV(24)]],
  ['nothing before the payday', [pay(60, NOV(24))], 850, 790, [NOV(24)]],
];
const KINDS = [['a pay-down card without a feed', 'mbna', {}], ['an everyday card', 'travelvisa', { payDown: false }]];
const complete = (label, rows, surplus, left) => { for (const [kind, card, options] of KINDS) test(`${kind}: ${label}`, () => {
  const both = close(card, rows, options);
  assert.deepEqual([both.saved, both.left], [['complete', surplus, 60], left]);
  assert.deepEqual(close(card, rows, { ...options, lines: 'card' }).saved, both.saved, 'as with the card line alone');
}); };
complete('the whole minimum', [pay(60, NOV(23))], 790, [NOV(23)]);
complete('more than the minimum', [pay(100, NOV(23))], 750, [NOV(23)]);
complete('two payments, the first is enough', [pay(60, NOV(23)), pay(40, NOV(30))], 750, [NOV(23)]);
complete('two payments that make the minimum together', [pay(40, NOV(23)), pay(20, NOV(30))], 790, [NOV(23), NOV(30)]);
for (const [label, rows, before, during, left] of EARLY) complete(label, rows, during, left);
complete('the whole minimum on the last day, more on the day after', [pay(60, '2026-12-03'), pay(40, '2026-12-04')], 790, ['2026-12-03']);

const seen = (amount, date) => bank('card', -amount, date, 'credit');
for (const [paid, surplus] of [[60, 770], [140, 710]]) test(`an everyday card with a purchase of 80: ${paid} paid`, () =>
  assert.deepEqual(close('travelvisa', [bank('card', 80, NOV(22), 'purchase'), pay(paid, NOV(23)), seen(paid, NOV(24))], { payDown: false }).saved, ['complete', surplus, 60]));

// What of the minimum was not sent in the period is not taken off in it: 850 less what left for the card. The rest goes on into the next period
// (OD-055, #2719; test/lib/cards-one-rule/RULE.md, 7), so none of these waits for it. One still pending is not there yet (#2796 waits for it).
for (const [label, surplus, rows, also = []] of [
  ['a part of the minimum', 810, [pay(40, NOV(23))]],
  ['two parts that fall short of it', 800, [pay(40, NOV(23)), pay(10, NOV(30))]],
  ['the rest after the period', 810, [pay(40, NOV(23)), pay(20, '2026-12-04')]],
  ['all of it after the period', 850, [pay(60, '2026-12-04')]],
  ['only a part of it, before the payday', 850, [pay(40, NOV(16))]],
  ['a part before the payday, the rest still pending', 850, [pay(40, NOV(16)), pay(20, NOV(24), { is_pending: true, status: 'pending' })]],
  ['a part before the payday, the rest after the period', 850, [pay(40, NOV(16)), pay(20, '2026-12-04')]],
  ['all of it before its statement', 850, [pay(60, NOV('08'))]],
  ['all of it before the payday, sent back after it', 850, [pay(60, NOV(16)), seen(60, NOV(17)),
    bank('card', 60, NOV(23), 'purchase', { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' })]],
  ['a payment still pending', 850, [pay(60, NOV(23), { is_pending: true, status: 'pending' })]],
  // The bank has not given the 60 back yet: the close waits for that too.
  ['a payment the card sent back', 790, [pay(60, NOV(23)), seen(60, NOV(24)),
    bank('card', 60, NOV(26), 'purchase', { payee: 'PAYMENT REVERSED', original_name: 'PAYMENT REVERSED', category_name: 'Transfer' })],
  ['publication:actuals-coverage-not-precise']],
]) test('the minimum is not met in the period: ' + label, () => {
  const { saved, reasons } = close('travelvisa', rows);
  assert.deepEqual([saved, reasons], [[also.length ? 'incomplete' : 'complete', surplus, 0], also]);
});

for (const [kind, card, options] of KINDS) for (const [label, rows, before, during] of EARLY) for (const lines of ['both', 'card']) test(`${kind}, ${lines === 'both' ? 'both ledger lines' : 'the card line alone'}: ${label}, open, saved and reopened`, () => {
  const on = (day, history) => shown(reading(card, rows, { ...options, lines, day }), history);
  const closes = [1, 2].map(i => Pg.project(capture(reading(card, rows, { ...options, lines, day: PAYDAYS[i] }))));
  const saved = closes.map(({ content }) => [content.sourceCompleteness.status, content.publication.closeStackSurplus?.amount]);
  assert.deepEqual(saved, [['complete', before], ['complete', during]], 'saved');
  assert.equal(on(NOV(19))[0], before, 'the period before, still open');
  assert.deepEqual(on('2026-12-03', closes.slice(0, 1)), [before, during], 'the last open day');
  assert.deepEqual(on(PAYDAYS[2], closes), [before, during], 'reopened');
  assert.deepEqual(on(PAYDAYS[2], closes.slice(0, 1)), [before, during], 'finished, before its close is saved');
  // 850 and 850, less every payment that left, once.
  assert.equal(before + during, 1700 - rows.reduce((sum, row) => sum + row.amount, 0), 'each payment once');
});

// The period before was saved by an older version, which took less off for the early payment than today's would. What its close did not
// take off is still to come off this period: once, and the same open, saved (by either writer) and reopened. The old close stays as it is.
const Read = require('../scripts/period-history-read'), Refresh = require('../scripts/period-history-refresh-capture'), Auto = require('../scripts/period-history-auto-capture');
const inputOf = x => ({ data: x.data, payload: x.payload, accountMap: x.accountMap, identity: x.identity, periods: [] });
function archive(records, broken = false) {
  const store = { onLoss: () => () => {}, claimWindow: async () => true, retire: async () => {},
    append: async ({ candidate }) => { records.push(Pg.project(candidate)); return { status: 'appended' }; },
    read: async ({ revisionId } = {}) => {
      if (revisionId === undefined) return records.map(({ content: { kind, period, closingState, asOf, sourceCompleteness } }, i) => ({ revisionId: 'r' + i, kind, period, closingState, asOf, sourceCompleteness }));
      if (broken) throw Object.assign(new Error('unreadable'), { code: 'history-record-invalid' });
      return structuredClone(records[Number(revisionId.slice(1))]);
    } };
  return store;
}
const WRITERS = {
  'the refresh': (x, store) => Refresh.captureOnce({ input: inputOf(x), store, now: () => new Date(x.payload.fetchedAt) }),
  'the scheduled one': (x, store) => Auto.runOnce({ canonical: x.data, env: {}, period: { start: PAYDAYS[1], end: '2026-12-03' }, windowStart: '2026-12-04T15:00:00.000Z',
    openStore: async () => store, observe: async () => ({ qualified: true, evidence: { payload: x.payload } }), buildInput: () => inputOf(x), now: () => new Date(x.payload.fetchedAt) }),
};
// An older close of the period before: its Surplus, and what it says it took off for the card.
function older(card, rows, options, surplus, took) {
  const record = Pg.project(capture(reading(card, rows, { ...options, day: PAYDAYS[1] }))), { publication } = record.content;
  const terms = publication.predictedEndingBalanceTerms;
  delete terms.manualCardPaymentBeyondMinimum;
  if (took) terms.manualCardPaymentBeyondMinimum = took;
  if (surplus === null) { delete publication.closeStackSurplus; return record; }
  publication.closeStackSurplus.amount = publication.balanceAfterDeductions = publication.afterHouseholdBudget = terms.balanceAfterDeductions = surplus;
  return record;
}
async function saveWith(writer, x, records, broken) {
  const result = await WRITERS[writer](x, archive(records, broken));
  return { result, close: records.find(({ content }) => content.kind === 'closing' && content.period.start === PAYDAYS[1]) };
}
const OLDER = [ // paid early, paid in this period, the old close's Surplus and what it took off; by hand this period: 850 - what is still to come off
  ['nothing of the 60', [pay(60, NOV(16))], 850, 0, 790],
  ['20 of the 60', [pay(60, NOV(16))], 830, 20, 810],
  ['all of the 60', [pay(60, NOV(16))], 790, 60, 850],
  ['nothing of the 40, 20 more paid since', [pay(40, NOV(16)), pay(20, NOV(24))], 850, 0, 790],
];
for (const [kind, card, options] of KINDS) for (const lines of ['both', 'card']) for (const [label, rows, before, took, during] of OLDER)
  test(`${kind}, ${lines === 'both' ? 'both ledger lines' : 'the card line alone'}: the older close took off ${label}`, async () => {
    const world = day => reading(card, rows, { ...options, lines, day }), old = older(card, rows, { ...options, lines }, before, took);
    assert.equal(before + during, 1700 - rows.reduce((sum, row) => sum + row.amount, 0), 'each payment once');
    assert.deepEqual(shown(world('2026-12-03'), [old]), [before, during], 'open');
    assert.deepEqual(shown(world(PAYDAYS[2]), [old]), [before, during], 'finished, before its close is saved');
    for (const writer of Object.keys(WRITERS)) {
      const records = [structuredClone(old)], { close: saved } = await saveWith(writer, world(PAYDAYS[2]), records);
      assert.deepEqual([saved?.content.sourceCompleteness.status, saved?.content.publication.closeStackSurplus?.amount], ['complete', during], writer + ' saves');
      assert.deepEqual(records[0], old, 'the old close is not rewritten');
      assert.deepEqual(shown(world(PAYDAYS[2]), records), [before, during], writer + ', reopened');
    }
  });
// With a bill of 90 due Nov 27 that nobody paid, 40 of the minimum paid early and 20 in this period: 850 - 90 - 20 = 740 when the
// period before took the 40 (810), and 40 less, 700, when its older close took nothing (850).
const HYDRO = { id: 'hydro', label: 'Invented hydro', frequency: 'monthly', day: 27, amount: 90, confidence: 'confirmed', payingAccount: 'chequing-a' };
for (const [kind, card, options] of KINDS) for (const lines of ['both', 'card']) for (const [label, before, took, during] of [['nothing', 850, 0, 700], ['the 40', 810, 40, 740]])
  test(`${kind}, ${lines === 'both' ? 'both ledger lines' : 'the card line alone'}, a bill of 90 unpaid: the older close took off ${label}`, async () => {
    const rows = [pay(40, NOV(16)), pay(20, NOV(24))], world = day => reading(card, rows, { ...options, lines, day, bills: [HYDRO] });
    const old = older(card, rows, { ...options, lines, bills: [HYDRO] }, before, took);
    assert.equal(before + during, 1700 - 40 - 20 - 90, 'each payment and the bill once');
    assert.deepEqual(shown(world('2026-12-03'), [old]), [before, during], 'open');
    assert.deepEqual(shown(world(PAYDAYS[2]), [old]), [before, during], 'finished, before its close is saved');
    for (const writer of Object.keys(WRITERS)) {
      const records = [structuredClone(old)], { close: saved } = await saveWith(writer, world(PAYDAYS[2]), records);
      assert.deepEqual([saved?.content.sourceCompleteness.status, saved?.content.publication.closeStackSurplus?.amount], ['complete', during], writer + ' saves');
      assert.deepEqual(shown(world(PAYDAYS[2]), records), [before, during], writer + ', reopened');
    }
  });
for (const writer of Object.keys(WRITERS)) {
  const [kind, card, options] = KINDS[1], rows = [pay(60, NOV(16))];
  test(`${writer}, no earlier close: the period before is taken to have lost the 60`, async () => {
    const { close: saved } = await saveWith(writer, reading(card, rows, options), []);
    assert.equal(saved.content.publication.closeStackSurplus.amount, 850);
  });
  test(`${writer}, an earlier close that cannot be read: nothing is saved`, async () => {
    const records = [older(card, rows, options, 850, 0)], { result, close: saved } = await saveWith(writer, reading(card, rows, options), records, true);
    assert.deepEqual([result.closing, saved, records.length], ['history-record-invalid', undefined, 1]);
  });
  test(`${writer}, an earlier close without a Surplus: nothing is given back, never too high`, async () => {
    const records = [older(card, rows, options, null)], x = reading(card, rows, options);
    assert.equal(shown(x, records)[1], 790, 'the page');
    const { close: saved } = await saveWith(writer, x, records);
    assert.equal(saved.content.publication.closeStackSurplus.amount, 790);
  });
}
// The saved closes say only what an earlier period took off. A provisional close of this same period is completed from the new reading:
// 790 by hand, never its own old figure printed again.
test('a provisional close at 700 is completed with the figure of the new reading', async () => {
  const [, card, options] = KINDS[1], x = reading(card, [pay(60, NOV(16))], options), records = [older(card, [pay(60, NOV(16))], options, 850, 0)];
  const { close: provisional } = await saveWith('the refresh', x, records), { content } = provisional;
  content.closingState = 'provisional';
  content.sourceCompleteness = { status: 'incomplete', reasons: ['publication:bills-actual-unavailable'] };
  content.publication.closeStackSurplus.amount = content.publication.balanceAfterDeductions = content.publication.afterHouseholdBudget = 700;
  await saveWith('the refresh', x, records);
  const closes = records.filter(row => row.content.kind === 'closing' && row.content.period.start === PAYDAYS[1]);
  assert.deepEqual(closes.map(row => row.content.publication.closeStackSurplus.amount), [700, 790]);
});
// A real transfer to Savings on each payday is each period's Surplus, whatever was paid early: 500 on Nov 20 and 600 on Dec 4.
for (const writer of Object.keys(WRITERS)) for (const [kind, card, options] of KINDS) test(`${kind}, ${writer}: with a payday transfer in both periods, the transfers stand`, async () => {
  const moved = (amount, date) => [bank('bills', amount, date, 'cash', { payee: 'AB987 TFR-TO ACCT', original_name: 'AB987 TFR-TO ACCT', category_name: 'Transfer' }),
    bank('savings', -amount, date, 'cash', { payee: 'AB987 TFR-FR ACCT', original_name: 'AB987 TFR-FR ACCT', category_name: 'Transfer' })];
  const rows = [pay(60, NOV(16)), ...moved(500, PAYDAYS[1]), ...moved(600, PAYDAYS[2])], x = reading(card, rows, options);
  const old = Pg.project(capture(reading(card, rows, { ...options, day: PAYDAYS[1] })));
  delete old.content.publication.predictedEndingBalanceTerms?.manualCardPaymentBeyondMinimum;
  assert.deepEqual(shown(x, [old]), [500, 600], 'finished, before its close is saved');
  const records = [old], { close: saved } = await saveWith(writer, x, records);
  assert.deepEqual([saved.content.publication.closeStackSurplus.basis, saved.content.publication.closeStackSurplus.amount], ['posted-payday-transfer', 600]);
  assert.deepEqual(shown(x, records), [500, 600], 'reopened');
});
// The period before is saved on Nov 20 as calculated; its real transfer to Savings, 500, leaves on Nov 21 and is added to that close as a
// correction. Its Surplus is then the 500, but what the close took off for the card is still what it said on Nov 20. By hand this period:
// 850 less what is still to come off, the same as without the correction. When the close does not say what it took, nothing is given back.
for (const [kind, card, options] of KINDS) for (const [label, rows, before, took, during] of [...OLDER, ['cannot say', [pay(60, NOV(16))], 790, 60, 790]])
  test(`${kind}, a transfer correction after the close that took off ${label}`, async () => {
    const moved = [['bills', 500, 'TO'], ['savings', -500, 'FR']].map(([account, amount, way]) => bank(account, amount, NOV(21), 'cash',
      { payee: `AB987 TFR-${way} ACCT`, original_name: `AB987 TFR-${way} ACCT`, category_name: 'Transfer' }));
    const world = day => reading(card, [...rows, ...moved], { ...options, day }), old = older(card, rows, options, before, took);
    if (label === 'cannot say') old.content.publication.predictedEndingBalanceTerms = null;
    const records = [old], first = structuredClone(old), nov21 = world(NOV(21));
    await Refresh.captureOnce({ input: inputOf(nov21), store: archive(records), transferPeriods: [{ start: PAYDAYS[0], amount: 500 }], now: () => new Date(nov21.payload.fetchedAt) });
    const correction = records.find(({ content }) => content.kind === 'actual-correction');
    assert.equal(correction?.content.publication.balanceAfterDeductions, 500, 'the correction is saved');
    assert.deepEqual(records[0], first, 'the close is not rewritten');
    const again = structuredClone(correction);
    again.content.publication.balanceAfterDeductions = 510;
    for (const [saved, transfer] of [[records, 500], [[...records, again], 510]]) {
      const reopened = async list => { const store = archive(list); return Read.recordsFrom(store, await store.read()); };
      assert.deepEqual(shown(world('2026-12-03'), await reopened(saved)), [transfer, during], 'open');
      for (const writer of Object.keys(WRITERS)) {
        const all = structuredClone(saved), { close: closed } = await saveWith(writer, world(PAYDAYS[2]), all);
        assert.deepEqual([closed?.content.sourceCompleteness.status, closed?.content.publication.closeStackSurplus?.amount], ['complete', during], writer + ' saves');
        assert.deepEqual(shown(world(PAYDAYS[2]), await reopened(all)), [transfer, during], writer + ', reopened');
      }
    }
  });
// The close of the period before is listed, but its record comes back empty or is not that close: how much it took off is not known, so
// nothing is saved, and the next good reading saves the figure by hand. A period that was never saved at all stops nothing: 850, as above.
for (const writer of Object.keys(WRITERS)) for (const [label, spoil] of [['is empty', () => null], ['has no content', record => ({ ...record, content: null })],
  ['has no publication', record => { delete record.content.publication; return record; }],
  ['is of another period', record => { record.content.period = { ...record.content.period, start: '2026-10-23', end: '2026-11-05' }; return record; }]])
  for (const kind of ['closing', 'actual-correction']) test(`${writer}, an earlier ${kind} that ${label}: nothing is saved`, async () => {
    const [, card, options] = KINDS[1], rows = [pay(60, NOV(16))], x = reading(card, rows, options), records = [older(card, rows, options, 850, 0)];
    if (kind === 'actual-correction') {
      const correction = structuredClone(records[0]);
      Object.assign(correction.content, { kind, reason: History.PAYDAY_TRANSFER_CORRECTION });
      records.push(correction);
    }
    const store = archive(records), good = store.read, last = 'r' + (records.length - 1), listed = records.length;
    store.read = async query => { const found = await good(query); return query?.revisionId === last ? spoil(found) : found; };
    const result = await WRITERS[writer](x, store);
    assert.deepEqual([result.closing, records.length], ['history-record-invalid', listed]);
    if (kind === 'closing') {
      const { close: saved } = await saveWith(writer, x, records);
      assert.equal(saved.content.publication.closeStackSurplus.amount, 790, 'a good reading later');
    }
  });
