'use strict';
// A saved period's Bills head is the open period's: household bills only, paid
// and total (Manual pages 21 and 22, amendment 3.1-1: a closed period keeps the
// figures it closed with). It counted every saved row, mortgage and card
// minimums included. Invented data only (cycle Feb 1-14 2030).
//
//   H1 the saved head equals the head the page showed before the close took
//      over, and the card prints it
//   H2 the listed rows, the bills load and the stored record are untouched
//   H3 a credit line's cash minimum, a carried card minimum and a part payment
//      are sorted and counted without the marks a saved row does not keep
//   H4 today's plan renaming, removing or adding a bill changes nothing
//   H5 a saved obligation today's plan no longer knows, or rows that do not add
//      back to the saved load, give a dash, never a sum
//   H6 a short payment that counted at what posted ("bill verified") reads so in
//      the saved head too; where two readings add up, a dash
//   H7 the stack prints the saved lines, also beside a payday sweep: income 200, bills 167.50, budget 12.34,
//      mortgage 1,100; the sweep says it is the amount that moved
//   H8 rows today's plan cannot sort print the one saved load, as before
//   H9 a card figure the record does not hold is a dash, never a 0
//   H10 an unfinished record that holds no Surplus keeps the period's last known one, dated (OD-045); a posted sweep and a
//      record with its own Surplus are never replaced; with nothing known it stays a dash
//   H12 the saved bills read as a running period's: the name, "Paid Feb 5" or "Due Feb 7", the amount and a check; a bill settled by its
//      schedule alone has no check, a part payment reads "Paid / Left", and a bill saved without its name has the one of today's plan
//   H11 a period with no saved close shows the newer of its kept reading and the archive's last row of it
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const F = require('../public/forecast');
const History = require('../scripts/private-period-history');
const Pg = require('../scripts/private-period-history-postgres');
const { START, END, NEXT, input } = require('./fixtures/private-period-history-input');

let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };
const same = (actual, expected, label) => { assert.deepStrictEqual(actual, expected, label); checks++; };

const cards = (() => {
  const sandbox = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, console };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-shell.js'), 'utf8'), sandbox);
  const shell = sandbox.window.StackBlocks;
  globalThis.StackBlocks = { register: () => {}, isEstimated: shell.isEstimated, estClass: shell.estClass,
    budgetTrust: shell.budgetTrust, barWidth: shell.barWidth, billName: shell.billName, billLabel: shell.billLabel, money: shell.money, pairMoney: shell.pairMoney };
  return require('../public/stack-cards.js');
})();

const monthly = (id, day, amount, extra = {}) => ({ id, label: 'Invented ' + id, frequency: 'monthly', day, amount,
  confidence: 'confirmed', payingAccount: 'chequing-a', ...extra });
const BILLS = [monthly('phone', 5, 88), monthly('water', 6, 49.5), monthly('gym', 7, 30)];
const OBLIGATIONS = [
  monthly('mortgage', 3, 1100, { debtId: 'mortgage', effect: 'payment' }),
  monthly('card-min', 4, 25, { debtId: 'travelvisa', effect: 'payment' }),
  monthly('heloc', 28, 70, { debtId: 'heloc', effect: 'capitalise', nonCash: true, cashPayment: 70, cashDay: 9,
    cashLabel: 'Invented line minimum', cashConfidence: 'confirmed' }),
];
const world = options => {
  const raw = input(options);
  raw.data.plan.bills = JSON.parse(JSON.stringify(BILLS));
  raw.data.plan.obligations = JSON.parse(JSON.stringify(OBLIGATIONS));
  return raw;
};

// The close: mortgage, water and phone paid.
function close(water = '49.50', verified = false) {
  const raw = world({ day: '2030-02-16', kind: 'closing', periodStart: START, income: true });
  raw.payload.categories.push({ id: 'invented-utilities', name: 'Utilities' });
  const pay = (id, amount, date, text) => raw.payload.transactions.push({ id: 'Invented-pay-' + id,
    account_id: 'Invented-account-0', date, amount, currency: 'cad', category_id: 'invented-utilities',
    payee: text, original_name: text.toUpperCase(), notes: 'bill paid: Invented ' + id, is_pending: false,
    updated_at: '2030-02-16T17:58:00Z', balance_last_update: '2030-02-16T17:58:00Z' });
  for (const [id, amount, date] of [['mortgage', '1100.00', '2030-02-03'], ['water', water, '2030-02-06'], ['phone', '88.00', '2030-02-05']]) {
    raw.identity.rules.push({ eventId: id, payeePattern: 'Invented ' + id + ' co', atlasAccountId: 'chequing-a', direction: 'debit',
      lunchMoneyItemNames: ['Invented ' + id] });
    pay(id, amount, date, 'Invented ' + id + ' co');
  }
  if (verified) raw.payload.transactions.find(tx => tx.id === 'Invented-pay-water').notes += '\nbill verified';
  delete raw.kind; delete raw.periodStart;
  const time = raw.capturedAt; delete raw.capturedAt;
  // The page's own reading of the period at the moment it is closed.
  const recommend = F.recommend;
  let advice = null;
  F.recommend = (...args) => { advice = recommend(...args); return advice; };
  try {
    const record = Pg.project(History.captureClosing(raw, { now: () => new Date(time) }));
    return { record, before: advice.payPeriodViews.find(row => row.start === START && row.end === END) };
  } finally { F.recommend = recommend; }
}
function replay(record, change, more) {
  const raw = world({ day: '2030-02-20', kind: 'first-observed', periodStart: NEXT });
  if (change) change(raw.data.plan);
  return F.recommend(raw.data.plan, '2030-02-20', { debts: [], periods: [], periodHistory: [record], ...more })
    .payPeriodViews.find(row => row.start === START && row.end === END);
}
const head = view => ({ paid: view.stackSummary.bills.atClose.paid, total: view.stackSummary.bills.atClose.total });
const edited = (record, change) => {
  const copy = JSON.parse(JSON.stringify(record));
  change(copy.content.publication);
  return copy;
};
const row = (publication, id) => publication.bills.find(item => item.id === id);

const { record, before } = close();
const stored = JSON.stringify(record);
const after = replay(record);

// H1.
ok(before && !before.capturedClose && after && after.capturedClose, 'the period is read open at the close and saved afterwards');
const whole = { paid: 137.5, total: 167.5 };
same({ paid: before.stackSummary.bills.paid, total: before.stackSummary.bills.other }, whole,
  'H1 the open head: phone and water paid, of phone 88 + water 49.50 + gym 30');
same(head(after), whole, 'H1 the saved head keeps the two figures');
const html = cards.buildCardsHTML({ data: {}, plan: {}, recommendation: { payPeriodViews: [after] },
  selectedPeriodKey: after.start, Forecast: {} });
const card = (html.split('data-stack-card="bills"')[1] || '').split('</summary>')[0];
ok(card.includes('$137.50') || card.includes('$138<'), 'H1 the card prints the paid figure: ' + card);
ok(/\$(167\.50|168)</.test(card) && !/1,[0-9]{3}/.test(card), 'H1 the card prints the household total, not every row: ' + card);

// H2.
same(after.bills.map(item => item.id).sort(), ['card-min', 'gym', 'heloc', 'mortgage', 'phone', 'water'],
  'H2 the mortgage and both minimums stay in the list');
same(after.stackSummary.bills.atClose.assigned, 1362.5, 'H2 the whole bills load is unchanged: 1,100 + 25 + 70 + 167.50');
same(JSON.stringify(record), stored, 'H2 nothing stored changes');

// H3.
ok(!Object.hasOwn(row(record.content.publication, 'heloc'), 'cashMinimum'), 'H3 the archive keeps no cash-minimum mark');
const carried = edited(record, publication => {
  publication.bills.push({ ...row(publication, 'card-min'), id: 'card-min#carried@2030-01-18', planned: 10, amount: 10, remaining: 10 });
  publication.periodBillLoad += 10;
  publication.totalBillsThisPeriod += 10;
});
same(head(replay(carried)), whole, 'H3 a carried card minimum is not a household bill');
const partPaid = edited(record, publication => {
  Object.assign(row(publication, 'phone'), { status: 'still due', actual: 50, remaining: 38 });
});
same(head(replay(partPaid)), { paid: 99.5, total: 167.5 }, 'H3 a part-paid bill counts once, whole; its paid 50 is paid');

// H4.
for (const [label, change] of Object.entries({
  'a bill renamed': plan => { plan.bills[0].label = 'Invented other name'; },
  'a bill removed': plan => { plan.bills.shift(); },
  'a bill added': plan => { plan.bills.push(monthly('internet', 8, 75)); },
  'the mortgage and a minimum renamed': plan => { plan.obligations[0].label = plan.obligations[1].label = 'Invented other name'; },
})) same(head(replay(record, change)), whole, 'H4 after the close, ' + label);

// H5.
const dash = { paid: null, total: null };
same(head(replay(record, plan => { plan.obligations.shift(); })), dash, 'H5 the mortgage left the plan: it cannot be sorted out');
same(head(replay(record, plan => { plan.obligations[1].id = 'card-min-new'; })), dash, 'H5 a minimum has a new id');
same(head(replay(edited(record, publication => { publication.periodBillLoad += 1; }))), dash, 'H5 the rows do not add back to the load');

// H6. Water verified at 40 of 49.50: counted, and paid, at 40.
const short = close('40.00', true);
same({ paid: short.before.stackSummary.bills.paid, total: short.before.stackSummary.bills.other }, { paid: 128, total: 158 },
  'H6 the open head: 88 + 40 paid, of phone 88 + water 40 + gym 30');
same(head(replay(short.record)), { paid: 128, total: 158 }, 'H6 the saved head reads the same');
// Phone and water both counted at what posted.
const both = edited(short.record, publication => { row(publication, 'phone').actual = 50; publication.periodBillLoad -= 38; });
same(head(replay(both)), { paid: 90, total: 120 }, 'H6 two short bills counted at what posted: 50 + 40, of 50 + 40 + 30');
// Phone and water each short by 38, one of them counted short: which one is not saved.
const either = edited(record, publication => {
  row(publication, 'phone').actual = 50; row(publication, 'water').actual = 11.5; publication.periodBillLoad -= 38;
});
same(head(replay(either)), dash, 'H6 two readings add up: a dash');

// H7.
const waterfall = require('../public/stack-waterfall.js');
const context = view => ({ data: { debts: [], accounts: [] }, recommendation: { payPeriodViews: [view] }, selectedPeriodKey: view.start });
const lines = view => {
  const html = waterfall.html(context(view), {}), text = part => part.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const of = key => { const at = html.split('data-row="' + key + '"');
    // The Surplus row's name is a block of its own; its amount and date follow it.
    return at.length === 2 ? text('<' + at[1].replace(key === 'surplus' ? '</div>' : '\0', ' ').split(/<\/li>|<\/div>|<ul/)[0]) : null; };
  return Object.fromEntries(['total', 'bills', 'budget', 'mortgage', 'credit', 'surplus'].map(key => [key, of(key)]));
};
const figures = { total: '= Total income $200', bills: '\u2212 Bills $168', budget: '\u2212 Budget $12',
  mortgage: '\u2212 Mortgage $1,100', credit: '\u2212 Credit \u2014' };
const { surplus: plain, ...saved } = lines(after);
same(saved, figures, 'H7 the saved lines');
ok(plain.startsWith('= Surplus') && !plain.includes('Transferred'), 'H7 a Surplus by the formula reads as before: ' + plain);
const swept = replay(edited(record, publication => {
  publication.closeStackSurplus = { amount: 480, basis: 'posted-payday-transfer', asOf: NEXT, trust: 'calculated' }; }));
const { surplus: moved, ...beside } = lines(swept);
// Credit is what the cards took off (amendment 3.13, tech lead 2026-12-30); without a sweep this record does not say it.
same(beside, { ...figures, credit: '\u2212 Credit $95' }, 'H7 the same lines beside a sweep');
same(moved, 'Surplus after deductions +$480 Transferred Feb 15: the amount moved to savings', 'H7 the sweep says what it is');
const historicalSweep = edited(record, publication => { publication.closeStackSurplus = { amount: 480, basis: 'posted-payday-transfer', asOf: NEXT, trust: 'calculated' }; });
const changedMinimums = plan => { plan.obligations.find(row => row.id === 'card-min').amount = 49; plan.obligations.find(row => row.id === 'heloc').cashPayment = 94; };
const oldSweepBytes = JSON.stringify(historicalSweep);
same(lines(replay(historicalSweep, changedMinimums)).credit, '\u2212 Credit $95', 'H7b two archived due minimums stand (25 + 70), not 49 + 94');
same(JSON.stringify(historicalSweep), oldSweepBytes, 'H7b the archived close bytes are untouched');
const noPlan = edited(historicalSweep, publication => { const min = row(publication, 'card-min'); delete min.planned; min.amount = 25; });
same(lines(replay(noPlan, changedMinimums)).credit, '\u2212 Credit \u2014', 'H7b missing archived due amount is a dash, not a partial sum');
// A mortgage paid at 1,090 and counted at it: the saved load is 10 less, and so is its line.
const shorter = replay(edited(record, publication => { row(publication, 'mortgage').actual = 1090; publication.periodBillLoad -= 10; }));
same([lines(shorter).mortgage, lines(shorter).bills], ['\u2212 Mortgage $1,090', figures.bills], 'H7 a short mortgage counts at what posted');

// H8.
const unsorted = lines(replay(record, plan => { plan.obligations.shift(); }));
same([unsorted.bills, unsorted.mortgage, unsorted.credit], ['\u2212 Bills and debt payments $1,363', null, null], 'H8 one line with the saved load');

// H9.
const credit = (() => {
  let draw = null;
  const window = { StackBlocks: { ...globalThis.StackBlocks, register: (_, render) => { draw = render; } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-credit.js'), 'utf8'), { window });
  return view => { const box = {}; draw(box, context(view)); return box.innerHTML; };
})();
const blank = (id, extra) => ({ id, label: 'Invented ' + id, spent: { amount: null, trust: 'unavailable', reasons: ['invented'] },
  currentPurchaseRepayment: { amount: null, trust: 'unavailable', reasons: ['invented'] }, minimum: { amount: null, trust: 'unavailable', reasons: [] }, ...extra });
const cardsOf = capturedClose => credit({ ...after, capturedClose, stackSummary: { ...after.stackSummary, credit: { totals: {}, lines: [blank('one'),
  blank('two', { spent: { amount: 40, trust: 'calculated', reasons: [] } })] } } });
const figureOf = (html, id) => html.split('card:' + id + '"')[1].split('stack-credit-fig')[1].split('</button>')[0].replace(/<svg.*/s, '').replace(/<[^>]*>/g, '').replace(/^[^>]*>/, '').trim();
const closed = cardsOf(after.capturedClose);
same([figureOf(closed, 'one'), figureOf(closed, 'two')], ['\u2014 / \u2014', '\u2014 / $40'], 'H9 no figure is a dash, a known one is printed');
ok(closed.includes('data-unpublished>\u2014 / \u2014<'), 'H9 the heading is a dash too');
same(figureOf(cardsOf(undefined), 'one'), '$0 / $0', 'H9 the open page keeps its 0 for a card with no known activity (amendment 3.6)');
// Where a reading kept with the picture knows them (amendment 3.12), the stack prints the pair, and a dash for the side it does not know.
const pairOf = rowTotals => lines({ ...after, stackSummary: { ...after.stackSummary, credit: { lines: [], totals: { rowTotals } } } }).credit;
same([pairOf({ paid: 40, total: 180 }), pairOf({ paid: null, total: 180 })], ['\u2212 Credit $40 / $180', '\u2212 Credit \u2014 / $180'], 'H9 a saved period with a kept reading');

// H10.
const last = { closedPeriods: { readings: [{ start: START, end: END, amount: -115, budget: 500, asOf: END }] } };
const kept = (surplus, state) => { const copy = edited(record, publication => { publication.closeStackSurplus = surplus; }); copy.content.closingState = state; return copy; };
const unfinished = surplus => kept(surplus, 'provisional'), own = { amount: 300, basis: 'period-formula', asOf: END, trust: 'calculated' };
const shown = (row, more) => { const s = replay(row, null, more).stackSummary.surplus; return [s.amount, s.trust, s.asOf]; };
same(shown(unfinished(null), last), [-115, 'estimated', END], 'H10 the last known figure stands');
same(shown(unfinished(null)), [null, 'unavailable', undefined], 'H10 nothing known: a dash');
same(shown(unfinished({ amount: 480, basis: 'posted-payday-transfer', asOf: NEXT, trust: 'calculated' }), last).slice(0, 1), [480], 'H10 a sweep stays the Surplus');
same(shown(kept(own, 'complete-at-capture'), last), [300, 'calculated', END], 'H10 a finished record keeps its own');
same(lines(replay(unfinished(null), null, last)).surplus, '= Surplus after deductions \u2212$115 As of ' + 'Feb 14', 'H10 the page says of which day it is');

// H11.
const DAY = '2030-02-10', opening = asOf => { const copy = edited(record, publication => { publication.closeStackSurplus = { ...own, asOf }; });
  copy.content.kind = 'first-observed'; copy.content.asOf = asOf; delete copy.content.closingState; return copy; };
const readOn = asOf => ({ closedPeriods: { readings: [{ ...last.closedPeriods.readings[0], asOf }] } });
same(shown(opening(DAY), readOn(END)), [-115, 'estimated', END], 'H11 the newer reading stands before an older row of the archive');
same(shown(opening(END), readOn(DAY)), [300, 'estimated', END], 'H11 and an archive row newer than the reading stands before it');

// H12.
{
  const window = { StackBlocks: { ...globalThis.StackBlocks, register() {} } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-sheet.js'), 'utf8'), { window, Intl, Date });
  globalThis.StackSheet = window.StackSheet; // the part payment is the drawer's rule
  const seen = (date, actual, id = 'phone') => ({ id, date, actual, postedOn: '2030-02-08' });
  const rows = (view, represented = [], more = []) => {
    const html = cards.buildCardsHTML({ data: { liveOverlay: { currentPeriodActuals: { representedActuals: represented } } }, plan: {},
      recommendation: { payPeriodViews: [view, ...more] }, selectedPeriodKey: view.start, Forecast: {} });
    const list = html.split('data-stack-card="bills"')[1].split('</details>')[0];
    ok(!/[Ss]ettle|[Rr]epresented|[Ss]chedule|observed|PAID|\u2212\$/.test(list), 'H12 no word of the record, no sign: ' + list);
    return [...list.matchAll(/<li class="sc-row sc-bill.*?<\/li>/g)].map(m => m[0].replace(/<svg.*?<\/svg>/g, '').replace(/<[^>]*>/g, '|').replace(/\|+/g, '|').replace(/^\||\|$/g, ''));
  };
  same(rows(after, [seen('2030-02-05', 88)]).sort(), ['Invented gym|Due Feb 7|$30', 'Invented phone|Paid Feb 8|$88|\u2713', 'Invented water|$50|\u2713'],
    'H12 two paid ones, the day of the payment where today\'s reading has it, and one that is due');
  same(rows(after, [seen('2030-02-05', 87)])[0], 'Invented phone|$88|\u2713', 'H12 no day from a payment of another amount');
  const byPlan = replay(edited(record, publication => { row(publication, 'phone').settlementBasis = 'schedule-trust-on-due'; }));
  same(rows(byPlan)[0], 'Invented phone|Due Feb 5|$88', 'H12 a bill nobody saw paid has no check');
  same(head(byPlan), { paid: 49.5, total: 167.5 }, 'H12 and the head counts water 49.50 alone as paid');
  same(rows(replay(partPaid))[0], 'Invented phone|Paid $50 \u00b7 Left $38|$88', 'H12 a part payment');
  const nameless = replay(edited(record, publication => { const bill = row(publication, 'phone'); bill.id = 'lm-recurring-0123456789ab'; delete bill.label; }));
  same(rows(nameless, [], [{ start: NEXT, bills: [{ id: 'lm-recurring-0123456789ab', label: 'Invented channel' }] }])[0], 'Invented channel|$88|\u2713', 'H12 its name of today');
  same(rows(nameless)[0], 'Bill|$88|\u2713', 'H12 never a line without a name');
}

console.log('PASS saved period Bills head is the household bills: ' + checks + ' checks');
