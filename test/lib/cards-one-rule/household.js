'use strict';
/* The invented household of the card table. It is the one of #2785 (test/lib/money-back/household.js there), with two bills a card can carry, a lighter play
 * (playLight: the refresh saver alone, six readings) and the Credit row. It is played day by day through the
 * real refresh, the page and both savers. Pay 1,000 each period into Bills. Budget 260: groceries 200, restaurants 60. Groceries of 200 are bought each
 * period. With nothing else a finished period is 1,000 - 200 = 800 and a running one 1,000 - 260 = 740.
 * What is read: before = December 4 to 17, as saved, and read again at the end; running and finished = December 18 to 31, on the page and in both saves;
 * next and later = January 1 to 14, running and finished; trip = the Spent of the goal "Invented trip" on January 14.
 * Invented figures only. */
const assert = require('node:assert/strict');
const path = require('node:path'), ROOT = path.join(__dirname, '..', '..', '..');
const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [
  { eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
  { eventId: 'phone', payeePattern: 'Invented Phone Co', atlasAccountId: 'chequing-a', direction: 'debit' }, ...[...require('../../../scripts/reconcile').CARD_IDS].slice(0, 2).map((id, i) => ({ eventId: i ? 'stream' : 'power', payeePattern: i ? 'Invented Streaming' : 'Invented Power', atlasAccountId: id, direction: 'debit' }))] };
require('../../../scripts/scoped-card-admission');
const driver = require('../refresh-household/driver')(ROOT, { identity });
const Packet = require('../../../scripts/assistant-packet');
const START = '2026-11-06', BEFORE = { start: '2026-12-04', end: '2026-12-17' }, PERIOD = { start: '2026-12-18', end: '2026-12-31' }, NEXT = { start: '2027-01-01', end: '2027-01-14' };
const BILLS = 'chequing-a', WEEKLY = 'chequing-b', SAVINGS = 'savings', KEPT = 'savings-dont-touch';
const CASH = { [KEPT]: 1004, [BILLS]: 1001, [WEEKLY]: 1002, [SAVINGS]: 1003 }, 
  // The plan's own card ids, taken from the code: card C (its note is its id), card M, card P that is only paid down, and one more.
  [P, D, C, M] = [...require('../../../scripts/reconcile').CARD_IDS], CARDS = { [D]: 2002, [M]: 2003, [C]: 2005, [P]: 2006 }, LOC = 'heloc', LOAN = { [LOC]: 2007 }; // the line of credit
const CATS = { Groceries: 501, Restaurants: 502, Payroll: 507, Transfer: 508, Fees: 509, Hobby: 519, Toys: 520, Phone: 513, Excluded: 521, 'Credit Card Payment': 522 };
const TRIP = 801, GIFTS = 802, TO = '2027-03-01';
const accountMap = { schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live',
  savingsLinks: { version: 1, anchorRevision: 1, links: [[TRIP, 'trip', '2027-02-20'], [GIFTS, 'gifts', '2027-02-25']].map(([tagId, id, occurrenceDate]) => ({ tagId, goalRef: { kind: 'commitment', id }, occurrenceDate, effectiveFrom: START, effectiveThrough: TO })) },
  mappings: [...Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: id.startsWith('savings') ? 'household-reserve' : 'household-cash' })),
    ...Object.entries({ ...CARDS, ...LOAN }).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'debts', id }, atlasRole: id === LOC ? 'heloc' : 'revolving-credit' }))] };
driver.setMap(accountMap);
const OPEN = { [KEPT]: 700, [BILLS]: 5000, [WEEKLY]: 3000, [SAVINGS]: 3000 };
const category = (id, label, plannedPayday) => ({ id, label, class: 'essential', plannedPayday, confidence: 'confirmed', from: [label] });
const household = ({ minimums = [], income = [], bills = [], plan = [200, 60], external = false, statementCloseDay = 8 } = {}) => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: Object.keys({ ...CARDS, ...LOAN }).map(id => ({ id, label: id === LOC ? 'HELOC' : 'Invented ' + id, structure: id === LOC ? 'Interest-only revolving' : 'Revolving', secured: id === LOC, balance: 500, pending: 0, rate: 0, limit: 8000, statementCloseDay, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: Object.keys(CASH).filter(id => id !== KEPT).map(id => ({ id, label: 'Invented ' + id, value: OPEN[id], evidenceDate: START, confidence: 'confirmed' })), heldElsewhere: [{ id: KEPT, value: OPEN[KEPT], class: 'purpose-reserve' }] },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }, ...income], bills: bills.map(bill => ({ firstDue: BEFORE.start, ...bill })),
    obligations: minimums.map(([debtId, day, amount]) => ({ id: debtId + '-min', label: 'Invented ' + debtId, debtId, effect: 'payment', frequency: 'monthly', day, firstDue: BEFORE.start, amount, confidence: 'confirmed', payingAccount: BILLS })), // none in November: no hand figure knows one
    commitments: [['trip', '2027-02-20', 600], ['gifts', '2027-02-25', 400]].map(([id, date, amount]) => ({ id, label: 'Invented ' + id, date, amount, confidence: 'confirmed', sinkingFund: true })), groups: [], funding: { options: [] },
    savingsEarmarks: { version: 1, currency: 'CAD', history: [{ revision: 1, confirmedAt: START, source: 'Invented anchor', pools: [{ poolId: 'pool', allocations: [] }] }],
      allocationPolicy: { order: 'due-date-first-combined-pool', effectiveFrom: START, source: 'Invented owner policy' },
      pools: [{ id: 'pool', accountId: SAVINGS, label: 'Invented pool', role: 'purpose-reserve', purpose: 'Invented items', goalRefs: [{ kind: 'commitment', id: 'trip' }, { kind: 'commitment', id: 'gifts' }] },
        { id: 'reserve', accountId: KEPT, label: 'Invented reserve', role: 'purpose-reserve', purpose: 'Invented reserve', reconciledOn: START, goalRefs: [] }] },
    savingsPoolObservation: { asOf: START, accounts: [SAVINGS, KEPT].map(accountId => ({ accountId, value: OPEN[accountId], currency: 'CAD', source: 'provider-observe:lunchmoney',
      evidenceDate: START, pendingState: 'clear' })) },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [P], opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: BILLS, purchases: [] } },
    budget: { categories: [category('groceries', 'Groceries', plan[0]), category('restaurants', 'Restaurants', plan[1])], ...(external ? { excluded: [{ from: 'Excluded' }] } : {}) } } });
const PAYS = ['2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18', '2027-01-01', '2027-01-15'].map(date => ({ acct: BILLS, date, amount: -1000, payee: 'Invented Employer', cat: 'Payroll' }));
const FOOD = ['2026-11-09', '2026-11-23', '2026-12-07', '2026-12-21', '2027-01-04'].map(date => ({ acct: WEEKLY, date, amount: 200, payee: 'Invented Grocer', cat: 'Groceries' }));
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);
const full = d => d.length === 2 ? '2026-12-' + d : d;
function snapshot(rows, day, hour, { form, groupDay } = {}) {
  const when = new Date(at(day, hour) - 600000).toISOString();
  const seen = rows.map((r, i) => ({ ...r, id: r.id || 500001 + i })).filter(r => (full(r.from || r.date)) <= day && !(r.until && day >= full(r.until)));
  const moved = id => seen.filter(r => r.acct === id && !r.pending).reduce((sum, r) => sum + r.amount, 0);
  const stamp = { currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' };
  const named = id => ({ name: 'Invented ' + id, display_name: 'Invented ' + id });
  // Lunch Money stamps when it first listed the row; `created` says otherwise.
  const entry = r => ({ id: r.id, created_at: new Date(at(full(r.created || r.from || r.date), 9) - 600000).toISOString(), date: full(r.date), amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.bank || r.payee, notes: r.notes || null, category_id: r.cat ? CATS[r.cat] : null,
    plaid_account_id: CASH[r.acct] || CARDS[r.acct] || LOAN[r.acct] || (r.acct === 'outside' ? 3001 : undefined), is_pending: r.pending === true, group_parent_id: r.group ? 700000 + r.group : null, status: 'reviewed', tag_ids: r.tag ? [r.tag] : [], recurring_id: null, plaid_metadata: null });
  const parents = [];
  for (const g of new Set(seen.filter(r => r.group).map(r => r.group))) {
    const m = seen.filter(r => r.group === g), e = m.map(entry);
    if (e.length < 2) { continue; }
    parents.push({ ...e[0], id: 700000 + g, date: groupDay === 'first' ? e[0].date : e.at(-1).date, amount: e.reduce((sum, r) => sum + Number(r.amount), 0).toFixed(4), payee: 'Invented group', original_name: 'Invented group', plaid_account_id: null, manual_account_id: null,
      is_group_parent: true, group_parent_id: null, tag_ids: m.filter(r => r.groupTag).map(r => r.groupTag), children: e.map(r => ({ ...r, manual_account_id: null })) });
  }
  let list = [...seen.map(r => { const e = entry(r); if (!parents.some(p => p.id === e.group_parent_id)) e.group_parent_id = null; return e; }), ...parents];
  if (form === 'line') list = list.filter(r => !r.group_parent_id);
  return { tags: [{ id: TRIP, name: 'Invented trip' }, { id: GIFTS, name: 'Invented gifts' }], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: name === 'Transfer' || name === 'Credit Card Payment' || name === 'Excluded',
    exclude_from_budget: false, archived: false, is_group: false })),
  accounts: [...(seen.some(r => r.acct === 'outside') ? [{ id: 3001, ...named('outside'), type: 'depository', subtype: 'checking', balance: (900 - moved('outside')).toFixed(2), limit: null, ...stamp }] : []), ...Object.entries(CASH).map(([id, n]) => ({ id: n, ...named(id), type: 'depository', subtype: 'checking', balance: (OPEN[id] - moved(id)).toFixed(2), limit: null, ...stamp })),
    ...Object.entries({ ...CARDS, ...LOAN }).map(([id, n]) => ({ id: n, ...named(id), type: 'credit', subtype: id === LOC ? 'checking' : 'credit card', balance: (500 + moved(id)).toFixed(2), limit: 8000, ...stamp }))],
  transactions: list };
}
const closes = (s, period) => { const saved = s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === period.start)
  .map(c => c.publication.closeStackSurplus?.amount ?? 'no figure'); return saved.length ? saved : ['not saved']; };
const viewOf = (data, start) => driver.advise(data).payPeriodViews.find(v => v.start === start);
const surplus = (data, start) => viewOf(data, start)?.stackSummary?.surplus?.amount ?? null;
async function play(rows, o = {}) {
  const all = [...PAYS, ...FOOD, ...rows], step = (day, hour) => [household(o), at(day, hour).toISOString(), snapshot(all, day, hour, o)];
  const [timed, pressed] = [driver.session(), driver.session()];
  const one = list => list.every(figure => figure === list[0]) ? list[0] : list;
  for (const s of [timed, pressed]) await s.refresh(...step('2026-12-17', 12), 'ok', false);
  await timed.timed(...step('2026-12-18', 0), BEFORE); await pressed.refresh(...step('2026-12-18', 1));
  const running = [];
  for (const s of [timed, pressed]) running.push(surplus((await s.refresh(...step('2026-12-31', 12), 'ok', o.readHistory===true)).data, PERIOD.start));
  if (o.restart) for (const s of [timed, pressed]) s.restart();
  await timed.timed(...step('2027-01-01', 0), PERIOD);
  const page = surplus((await pressed.refresh(...step('2027-01-01', 1))).data, PERIOD.start), last = (await pressed.refresh(...step('2027-01-14', 12))).data;
  await timed.refresh(...step('2027-01-14', 12), 'ok', false);
  await timed.timed(...step('2027-01-15', 0), NEXT);
  const end = (await pressed.refresh(...step('2027-01-15', 1))).data;
  const goal = Packet.buildPacket({ data: last, periods: null, env: {}, questionsMarkdown: '' }).forecast.savingsItems?.items?.find(item => item.id === 'commitment:trip'); // none while the reading withholds the goals
  return { before: one([...closes(timed, BEFORE), ...closes(pressed, BEFORE), surplus(last, BEFORE.start) ?? closes(timed, BEFORE)[0]]), running: one(running),
    finished: one([page, ...closes(timed, PERIOD), ...closes(pressed, PERIOD), surplus(last, PERIOD.start)]), next: surplus(last, NEXT.start),
    later: one([surplus(end, NEXT.start), ...closes(timed, NEXT), ...closes(pressed, NEXT)]), trip: goal?.spent?.amount ?? null };
}
async function playLight(rows, o = {}) {
  const all = [...PAYS, ...FOOD, ...rows], step = (day, hour) => [household(o), at(day, hour).toISOString(), snapshot(all, day, hour, o)], s = driver.session(), one = list => list.every(v => v === list[0]) ? list[0] : list;
  await s.refresh(...step('2026-12-17', 12), 'ok', false); await s.refresh(...step('2026-12-18', 1));
  const eve = (await s.refresh(...step('2026-12-31', 12))).data, running = surplus(eve, PERIOD.start), rowOf = o.card && viewOf(eve, PERIOD.start).stackSummary.credit.lines.find(l => l.id === o.card)?.creditRow, page = surplus((await s.refresh(...step('2027-01-01', 1))).data, PERIOD.start);
  const last = (await s.refresh(...step('2027-01-14', 12))).data, end = (await s.refresh(...step('2027-01-15', 1))).data;
  return { ...(rowOf ? { row: rowOf.paid + ' / ' + rowOf.total } : {}), before: one([...closes(s, BEFORE)]), running, finished: one([page, ...closes(s, PERIOD), surplus(last, PERIOD.start)]), next: surplus(last, NEXT.start), later: one([surplus(end, NEXT.start), ...closes(s, NEXT)]) };
}
const EMPTY = { before: 800, running: 740, finished: 800, next: 740, later: 800, trip: 0 };
// Plays every case of one part. Every household is played, then all that differ from the figures worked out by hand are named.
async function prove(cases) {
  await driver.ready;
  const wrong = [];
  for (const { name, rows, hand, options } of cases) {
    const want = { ...EMPTY, ...hand }, got = await play(rows, options).catch(error => ({ error: String(error.message) }));
    for (const key of Object.keys(want)) if (JSON.stringify(got[key]) !== JSON.stringify(want[key])) wrong.push(`${name}: ${key} ${want[key]} by hand, ${got.error || JSON.stringify(got[key])} shown`);
  }
  driver.close();
  assert.deepEqual(wrong, []);
  console.log(`PASS ${cases.length} households, each as worked out by hand`);
}
// A card's own note is "card payment: " and its name; card D's name is in the code's list of minimum payment categories.
const NOTE_D = 'card payment: ' + Object.entries(require('../../../scripts/card-minimum-category').CATEGORIES).find(([, id]) => id === D)[0].replace(/^Minimum payment - /, '');
module.exports = { snapshot, at, PAYS, FOOD, closes, surplus, accountMap, playLight, TRIP, cards: { C, M, P, D, LOC, NOTE_D }, play, prove, driver, household };
