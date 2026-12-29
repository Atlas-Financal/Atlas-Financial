'use strict';
// #2719, OD-055 (owner, #821 7173859561: "if by the end of the pay period of I still owe a portion of what ever could it just roll over to the
// next one?"). A finished pay period takes off what was really paid of a minimum inside it and is saved, once. What is left comes off the next
// period, once, while it is owed and when it is paid; still unpaid at that close, it rolls on the same way.
// Invented household: pay 1,000 on Dec 18, Jan 1, 15 and 29, Budget 150 and 150 of groceries in every period, a card minimum of 37 due Dec 30.
// Every figure is from the money that leaves: 1,000 - 150 = 850, with the 37 off 813. A purchase on the card is in the Budget of its own
// period, so of a minimum only what goes beyond it is still to come: 17 bought, 37 - 17 = 20.
const assert = require('node:assert/strict');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const H = require('./acceptance/harness');
const Live = require('../scripts/live-plan');
const Refresh = require('../scripts/period-history-refresh-capture');
const Auto = require('../scripts/period-history-auto-capture');
const Pg = require('../scripts/private-period-history-postgres');
const History = require('../scripts/period-history-read');
const { loadStackPage } = require('./lib/budget-page-harness');
const { pgWorld, withClaims } = require('./fixtures/period-history-pg-double');

const PERIODS = [['2026-12-18', '2026-12-31'], ['2027-01-01', '2027-01-14'], ['2027-01-15', '2027-01-28']].map(([start, end]) => ({ start, end }));
const PAYDAYS = [...PERIODS.map(p => p.start), '2027-01-29'], BILLS = 'chequing-a', WEEKLY = 'chequing-b', CARD = 'travelvisa', OTHER = 'cashback', LINE = 'heloc';
const NAME = { [CARD]: 'Travel Visa', [OTHER]: 'TD Cash Back Visa' };
const row = (date, account, amount, category = 'Groceries', extra = {}) => ({ date, account, amount, category, ...extra });
// A card payment is named by its note; one to the line of credit has the same bank reference on both sides.
const paid = (amount, date, card = CARD) => (card === LINE
  ? [['TO', BILLS, amount], ['FR', LINE, -amount]].map(([way, account, cents]) => row(date, account, cents, 'Transfer', { payee: 'EF' + date.slice(8) + '9 TFR-' + way + ' 7654321' }))
  : [row(date, BILLS, amount, 'Transfer', { payee: 'AB123 TFR-TO C/C', notes: 'card payment: ' + NAME[card] }), row(date, card, -amount, 'Transfer', { payee: 'PAYMENT - THANK YOU' })]);
const bought = (amount, date = '2026-12-20') => row(date, CARD, amount);
const statement = (day, minimum) => ({ scheduledDate: day, dueDate: day, minimum, currency: 'cad', confidence: 'confirmed' });
const minimum = (known, o = {}) => { const day = o.due || '2026-12-30', { due, ...rest } = o;
  return { id: 'minimum', label: 'Invented minimum', debtId: CARD, effect: 'payment', frequency: 'monthly', day: Number(day.slice(8)), firstDue: day, lastDue: day, amount: 37,
    payingAccount: BILLS, confidence: 'estimated', ...rest, ...(known ? { statementOccurrences: [statement(day, rest.amount || 37)] } : {}) }; };

function observation(asOf, { rows = [], minimums }) {
  const w = H.baseWorld(asOf);
  w.windowStart = '2026-12-04';
  w.income[0] = { ...w.income[0], anchor: PAYDAYS[0], amount: 1000 };
  w.budget[0].plannedPayday = 150; w.budget[1].plannedPayday = 0;
  w.debts = [CARD, OTHER].map((id, i) => {
    w.accounts.push({ id, label: 'Invented Card ' + (i + 1), providerId: 9101 + i, role: 'revolving-credit', collection: 'debts', value: 1000, held: true, balanceDate: asOf, raw: { credit_limit: 5000 } });
    return { id, label: 'Invented Card ' + (i + 1), structure: 'Revolving', secured: false, balance: 1000, pending: 0, limit: 5000, rate: 0, evidenceDate: asOf, statementCloseDay: 12 };
  });
  if (minimums.some(m => m.debtId === LINE)) {
    w.accounts.push({ id: LINE, label: 'Invented line', providerId: 9111, role: 'heloc', collection: 'debts', value: 5000, held: true, balanceDate: asOf, raw: { credit_limit: 9000 } });
    w.debts.push({ id: LINE, label: 'Invented line', structure: 'Interest-only revolving', secured: true, balance: 5000, pending: 0, limit: 9000, rate: 0, evidenceDate: asOf });
  }
  w.obligations = JSON.parse(JSON.stringify(minimums));
  const all = [...PAYDAYS.map(date => row(date, BILLS, -1000, 'Payroll', { payee: 'Invented employer' })),
    ...['2026-12-19', '2027-01-02', '2027-01-16', '2027-01-30'].map(date => row(date, WEEKLY, 150)), ...rows];
  for (const tx of all.filter(tx => tx.date <= asOf)) {
    const account = w.accounts.find(a => a.id === tx.account);
    w.transactions.push(H.lm({ ...tx, providerAccountId: account.providerId }));
    account.value += account.held ? tx.amount : -tx.amount;
  }
  w.planPatch = plan => { plan.opening = { asOf: PAYDAYS[0], representedEvents: [] };
    plan.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [], ...require('./fixtures/card-coverage-opening')(w.windowStart) }; };
  H.productionOpening(w);
  const payload = H.rawPayload(w);
  for (const tx of payload.transactions) if (/PAYMENT|TFR-TO/.test(tx.payee)) Object.assign(tx, { category_id: null, category_name: 'Credit Card Payment' });
  for (const account of payload.plaid_accounts) Object.assign(account, { status: 'active', balance_last_update: payload.fetchedAt, last_fetch: payload.fetchedAt, plaid_last_successful_update: payload.fetchedAt });
  return { payload, data: H.canonicalOf(w, H.planOf(w)), accountMap: H.accountMapOf(w), identity: H.identityOf(w), periods: [] };
}
async function shown(world, day, period, records = []) {
  const page = await loadStackPage({ data: { ...Live.fromObservation(observation(day, world)).data, periodHistory: records } });
  assert.equal(page.status(), 'rendered');
  return page.context().recommendation.payPeriodViews.find(v => v.start === period.start)?.stackSummary?.surplus?.amount ?? null;
}
function archive() {
  const world = pgWorld(); withClaims(world.catalog);
  const client = new world.Client({}); client.seen = 4;
  const store = Pg.createPeriodHistoryPostgresStore({ client, claims: true });
  return { ...store, async records() { return History.recordsFrom(store, await store.read({ withRecords: true })); }, onLoss: () => () => {}, retire: async () => {} };
}
const closes = async (book, period) => (await book.records()).filter(r => r.content.kind === 'closing' && r.content.period.start === period.start)
  .map(r => r.content.publication.closeStackSurplus?.amount ?? null);
const plus = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
async function saveBoth(world, period, day, books) {
  const input = observation(day, world), now = () => new Date(input.payload.fetchedAt);
  await Refresh.captureOnce({ input, store: books[0], now });
  await Auto.runOnce({ canonical: input.data, env: {}, period, windowStart: input.payload.fetchedAt, openStore: async () => books[1],
    observe: async () => ({ qualified: true, evidence: { payload: input.payload } }), buildInput: () => input, now });
}
// Per period: [on its last day, once finished, saved by the refresh, saved by the timer]. Each close is read the day after the period and again
// five days later; a saved figure never changes.
async function play(world) {
  const books = [archive(), archive()], out = [];
  for (const period of PERIODS) {
    const running = await shown(world, period.end, period, await books[0].records());
    for (const day of [plus(period.end, 1), plus(period.end, 5)]) await saveBoth(world, period, day, books);
    const finished = await shown(world, plus(period.end, 5), period, await books[0].records());
    const saved = await Promise.all(books.map(book => closes(book, period)));
    out.push([running, finished, ...saved.map(list => (list.length === 1 ? list[0] : list.length ? list : 'none'))]);
  }
  return out;
}
const all = x => (x.length === 4 ? x : Array.isArray(x) ? [x[0], x[1], x[1], x[1]] : [x, x, x, x]);
const WAITS = [813, null, 'none', 'none']; // not saved: nobody can prove whether the minimum was paid
// Hand figures per period: one number, or [on the last day, finished and saved].
const CASES = {
  'paid inside': [paid(37, '2026-12-30'), [813, 850, 850]],
  'never paid': [[], [[813, 850], [813, 850], [813, 850]]],
  'dated by the bank on payday': [paid(37, '2027-01-01'), [[813, 850], 813, 850]],
  'paid four days late': [paid(37, '2027-01-04'), [[813, 850], 813, 850]],
  'paid two periods late': [paid(37, '2027-01-20'), [[813, 850], [813, 850], 813]],
  '17 bought, never paid': [[bought(17)], [[813, 833], [830, 850], [830, 850]]],
  '17 bought, paid late': [[bought(17), ...paid(37, '2027-01-04')], [[813, 833], 830, 850]],
  '60 bought, never paid': [[bought(60)], [790, 850, 850]],
  '60 bought, paid late': [[bought(60), ...paid(37, '2027-01-04')], [790, 850, 850]],
  '20 paid inside, 17 late': [[...paid(20, '2026-12-30'), ...paid(17, '2027-01-04')], [[813, 830], 833, 850]],
};
// More than one minimum, and the line of credit. The 30 is a second minimum of the same card, due Jan 12; the 20 is another card's.
const next = known => minimum(known, { id: 'next', due: '2027-01-12', amount: 30 });
const line = minimum(false, { debtId: LINE, confidence: 'confirmed' });
const cashLine = { id: 'line', label: 'Invented line', debtId: LINE, effect: 'capitalise', nonCash: true, frequency: 'monthly', day: 30, firstDue: '2026-12-30', lastDue: '2026-12-30', amount: 37,
  cashPayment: 37, cashLabel: 'Invented minimum', cashDay: 30, cashFirstDue: '2026-12-30', cashLastDue: '2026-12-30', payingAccount: BILLS, confidence: 'confirmed' };
const interest = row('2026-12-22', CARD, 5, 'Uncategorised', { payee: 'INTEREST CHARGES' });
const MORE = [
  ...[true, false].flatMap(known => { const one = [minimum(known)], two = [minimum(known), minimum(known, { id: 'other', debtId: OTHER, amount: 20 })]; return [
    ['two cards, never paid', two, [], [[793, 850], [793, 850], [793, 850]]],
    ['two cards, one paid late', two, paid(37, '2027-01-04'), [[793, 850], [793, 813], [830, 850]]],
    // What nobody owes to a planned amount does not roll (#2379); to a statement it does.
    ['17 bought, 20 paid inside', one, [bought(17), ...paid(20, '2026-12-30')], known ? [[813, 830], [833, 850], [833, 850]] : [[813, 830], 850, 850]],
    ['5 of interest, never paid', one, [interest], [[813, 845], [818, 850], [818, 850]]],
    ['50 paid late', one, paid(50, '2027-01-04'), [[813, 850], 800, 850]],
    ['paid and returned inside', one, [...paid(37, '2026-12-28'), ...paid(-37, '2026-12-30')], [[813, 850], [813, 850], [813, 850]]],
    ['a new minimum: both paid at once', [minimum(known), next(known)], paid(67, '2027-01-08'), [[813, 850], 783, 850]],
    ['a new minimum: both paid', [minimum(known), next(known)], [...paid(37, '2027-01-04'), ...paid(30, '2027-01-12')], [[813, 850], 783, 850]],
    // The card shows a payment and nobody knows where it came from: December waits. A statement's rest is held on, as before; a planned one is not.
    ['a payment of unknown source on the card', one, paid(37, '2026-12-30').slice(1), known ? [WAITS, [813, 850], [813, 850]] : [WAITS, 850, 850]],
    // 37 of the 67 is paid: 30 is still owed.
    ['two of one card in one period, 37 paid late', [minimum(known), minimum(known, { id: 'first', due: '2026-12-22', amount: 30 })], paid(37, '2027-01-04'), [[783, 850], [783, 813], [820, 850]]],
    ['two of one card in one period, never paid', [minimum(known), minimum(known, { id: 'first', due: '2026-12-22', amount: 30 })], [], [[783, 850], [783, 850], [783, 850]]],
  ].map(([name, ...rest]) => [name + (known ? ', statement' : ', planned'), ...rest]); }),
  ['a new planned minimum, the old one paid', [minimum(false), next(false)], paid(37, '2027-01-04'), [[813, 850], [783, 813], [820, 850]]],
  ...[['', line], [', cash leg', cashLine]].flatMap(([form, own]) => [
    ['paid inside', paid(37, '2026-12-30', LINE), [813, 850, 850]],
    ['never paid', [], [[813, 850], [813, 850], [813, 850]]],
    ['dated by the bank on payday', paid(37, '2027-01-01', LINE), [[813, 850], 813, 850]],
    ['20 paid inside, 17 late', [...paid(20, '2026-12-30', LINE), ...paid(17, '2027-01-04', LINE)], [[813, 830], 833, 850]],
    ['a payment of unknown source on the line', paid(37, '2026-12-30', LINE).slice(1), [WAITS, 850, 850]],
    ['a payment that names nobody', paid(37, '2026-12-30', LINE).slice(0, 1), [[776, ...WAITS.slice(1)], 850, 850]],
  ].map(([name, rows, want]) => ['line of credit' + form + ', ' + name, [own], rows, want])),
];
module.exports = { observation, shown, saveBoth, archive, closes, play, all, minimum, statement, paid, bought, row, CASES, PERIODS, CARD, OTHER, LINE, plus };
// December saved with the minimum paid; in January its proof is gone (the note was removed). The close took it off for good: 850, not 813.
async function proofGoneAfterTheSave(own) {
  const rows = paid(37, '2026-12-30', own.debtId), minimums = [own], books = [archive(), archive()];
  await saveBoth({ rows, minimums }, PERIODS[0], '2027-01-01', books);
  const later = { rows: [{ ...rows[0], notes: undefined, payee: 'AB123 TFR-TO C/C' }], minimums }, records = await books[0].records();
  return [await shown(later, '2027-01-10', PERIODS[1], records), await shown(later, '2027-01-18', PERIODS[1], records)];
}
// The money left on Dec 30, but the bank shows it only on `seen`; or it is still pending on Dec 31 and posts on Jan 3 as `posted` (null: never).
// The close waits three days. What shows up after that comes off the next period, once; never in both and never in neither.
const SEEN = [
  ['seen Jan 3', '2027-01-03', null, 813, [850, 850]], ['seen Jan 7, after the save', '2027-01-07', null, 850, [813, 813]],
  ['pending, posts with its old date', null, '2026-12-31', 813, [850, 850]], ['pending, posts as Jan 2', null, '2027-01-02', 850, [813, 813]], ['pending, gone', null, 'gone', 850, [813, 850]]];
async function seenLate([name, seen, posts, december, january], [kind, one, card]) {
  const at = day => ({ minimums: [one], rows: seen ? (day >= seen ? paid(37, '2026-12-30', card) : [])
    : day < '2027-01-03' ? [{ ...paid(37, '2026-12-31', card)[0], pending: true }] : posts === 'gone' ? [] : paid(37, posts, card) });
  const books = [archive(), archive()], label = kind + ', ' + name;
  for (const day of ['2027-01-01', '2027-01-02', '2027-01-04', '2027-01-08']) {
    await saveBoth(at(day), PERIODS[0], day, books);
    for (const book of books) assert.deepEqual(await closes(book, PERIODS[0]), day < '2027-01-04' ? [] : [december], label + ', saved on ' + day);
  }
  const got = [];
  for (const day of ['2027-01-10', '2027-01-19']) got.push(await shown(at(day), day, PERIODS[1], await books[0].records()));
  assert.deepEqual(got, january, label + ', the next period');
}
async function run(only, part = [0, 1]) {
  const list = [...[true, false].flatMap(known => Object.entries(CASES).map(([name, [rows, want]]) => [name + (known ? ', statement' : ', planned'), [minimum(known)], rows, want])), ...MORE];
  const wrong = [];
  for (const [i, [name, minimums, rows, want]] of list.entries()) {
    if (only && !name.includes(only) || i % part[1] !== part[0]) continue;
    const got = await play({ rows, minimums });
    if (JSON.stringify(got) !== JSON.stringify(want.map(all))) wrong.push(name + '\n    by hand ' + JSON.stringify(want.map(all)) + '\n    shown   ' + JSON.stringify(got));
  }
  if (!only && part[0] === 0) for (const own of [minimum(true), minimum(false), line]) assert.deepEqual(await proofGoneAfterTheSave(own), [850, 850], 'the proof is gone after the save');
  const kinds = [['statement', minimum(true)], ['planned', minimum(false)], ['line of credit', line, LINE]];
  for (const [i, kind] of kinds.entries()) for (const row of SEEN) if (!only && i % part[1] === part[0]) {
    try { await seenLate(row, kind); } catch (error) { wrong.push(error.message); }
  }
  assert.equal(wrong.length, 0, wrong.length + ' wrong:\n' + wrong.join('\n'));
  console.log('an unpaid minimum rolls over once, and its period is saved: all by hand');
}
module.exports.run = run;
// Half of the cases; the other half is test-unpaid-minimum-rolls-over-2.js.
if (require.main === module) run(process.argv[2], process.argv[2] ? undefined : [0, 2]).catch(error => { console.error(error.message); process.exitCode = 1; });
