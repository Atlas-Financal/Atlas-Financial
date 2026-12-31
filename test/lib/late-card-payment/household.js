'use strict';
/* An invented household, played through the real refresh, the page and both savers, for card payments that the ledger lists only after the pay
 * period they left in was saved. Pay 1,000 each period into Bills, groceries of 200 planned and bought with cash: with nothing else every figure
 * is 800. Periods: December 18 to 31, January 1 to 14, January 15 to 28.
 * A row is `{ acct, date, amount, ..., from, until }`: listed from `from` (else its date) until `until`; Lunch Money's created_at is the first listing
 * unless `created` says otherwise. Every household has a server restart after the December save, after the late rows and after the January save.
 * What is read: ending = December, last day; ended = its saved figure in both savers and on the page; running, finished = January; after = January 15
 * to 28, running and finished. Where readings that must agree do not, all are shown. Invented figures only. */
const path = require('node:path'), ROOT = path.join(__dirname, '..', '..', '..');
const BILLS = 'chequing-a', WEEKLY = 'chequing-b', SAVINGS = 'savings', KEPT = 'savings-dont-touch', CARD = 'cashback', CARD2 = 'travelvisa', PAY_DOWN = 'triangle', LOC = 'heloc';
const ID = { [BILLS]: 1001, [WEEKLY]: 1002, [SAVINGS]: 1003, [KEPT]: 1004, [CARD]: 2002, [CARD2]: 2005, [PAY_DOWN]: 2006, [LOC]: 2007 };
const CASH = [BILLS, WEEKLY, SAVINGS, KEPT], CARDS = [CARD, CARD2, PAY_DOWN], isCash = id => CASH.includes(id);
const NAMES = { [CARD]: 'TD Cash Back Visa', [CARD2]: 'TD Travel Visa', [PAY_DOWN]: 'Triangle Mastercard', [LOC]: 'HELOC' };
const CATS = { Groceries: 501, Payroll: 507, Transfer: 508, Utilities: 512, 'Credit Card Payment': 522 }, START = '2026-11-06';
const OPEN = { [BILLS]: 5000, [WEEKLY]: 3000, [SAVINGS]: 3000, [KEPT]: 700, [LOC]: 9000 };
const PERIODS = [{ start: '2026-12-04', end: '2026-12-17' }, { start: '2026-12-18', end: '2026-12-31' }, { start: '2027-01-01', end: '2027-01-14' }, { start: '2027-01-15', end: '2027-01-28' }];
const map = { schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live', mappings: Object.entries(ID).map(([id, n]) => ({ providerAccountId: String(n),
  canonical: { collection: isCash(id) ? 'cash' : 'debts', id }, atlasRole: id === LOC ? 'heloc' : CARDS.includes(id) ? 'revolving-credit' : id.startsWith('savings') ? 'household-reserve' : 'household-cash' })) };
const household = ({ minimums = [], bills = [], since = START } = {}) => (START => ({ meta: { asOf: START, title: 'Invented household' }, accounts: [], revolvingExtra: [],
  debts: [...CARDS, LOC].map(id => ({ id, label: NAMES[id], structure: id === LOC ? 'Interest-only revolving' : 'Revolving', secured: id === LOC, balance: OPEN[id] || 500, pending: 0, rate: 0,
    limit: 20000, statementCloseDay: 8, evidenceDate: START })),
  plan: { opening: { asOf: START, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
    startingCash: { breakdown: CASH.filter(id => id !== KEPT).map(id => ({ id, label: 'Invented ' + id, value: OPEN[id], evidenceDate: START, confidence: 'confirmed' })), heldElsewhere: [{ id: KEPT, value: OPEN[KEPT], class: 'purpose-reserve' }] },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 1000, confidence: 'confirmed' }], bills,
    obligations: minimums.map(([debtId, day, amount]) => ({ id: debtId + '-min', label: NAMES[debtId], debtId, effect: 'payment', frequency: 'monthly', day, amount, confidence: 'confirmed', payingAccount: BILLS })),
    commitments: [{ id: 'trip', label: 'Invented trip', date: '2027-05-01', amount: 600, confidence: 'confirmed', sinkingFund: true }], groups: [], funding: { options: [] },
    savingsEarmarks: { version: 1, currency: 'CAD', history: [{ revision: 1, confirmedAt: START, source: 'Invented anchor', pools: [{ poolId: 'pool', allocations: [] }] }],
      allocationPolicy: { order: 'due-date-first-combined-pool', effectiveFrom: START, source: 'Invented owner policy' },
      pools: [{ id: 'pool', accountId: SAVINGS, label: 'Invented pool', role: 'purpose-reserve', purpose: 'Invented items', goalRefs: [{ kind: 'commitment', id: 'trip' }] },
        { id: 'reserve', accountId: KEPT, label: 'Invented reserve', role: 'purpose-reserve', purpose: 'Invented reserve', reconciledOn: START, goalRefs: [] }] },
    savingsPoolObservation: { asOf: START, accounts: [SAVINGS, KEPT].map(accountId => ({ accountId, value: OPEN[accountId], currency: 'CAD', source: 'provider-observe:lunchmoney', evidenceDate: START, pendingState: 'clear' })) },
    cardPurchaseCoverage: { rule: 'aggregate-per-card-per-pay-period', payDownOnly: [PAY_DOWN], opening: { asOf: START, confirmed: true, currency: 'cad', fundingAccountId: BILLS, purchases: [] } },
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 200, confidence: 'confirmed', from: ['Groceries'] }] } } }))(since);
const next = (day, n) => new Date(Date.parse(day) + n * 864e5).toISOString().slice(0, 10);
const every = (first, count, row) => Array.from({ length: count }, (_, i) => ({ ...row, date: new Date(Date.parse(first) + i * 14 * 864e5).toISOString().slice(0, 10) }));
const ALWAYS = [...every('2026-11-06', 7, { acct: BILLS, amount: -1000, payee: 'Invented Employer', cat: 'Payroll' }), ...every('2026-11-09', 6, { acct: WEEKLY, amount: 200, payee: 'Invented Grocer', cat: 'Groceries' })];
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 36e5);
function snapshot(rows, day, hour, { stale } = {}) {
  const now = at(day, hour), when = new Date(now - 6e5).toISOString(), first = r => r.from || r.date;
  const still = stale && day > stale.from && day < stale.to, shown = still ? at(stale.from, 11).toISOString() : when; // the feed of Bills stands still
  const seen = rows.map((r, i) => ({ id: 500001 + i, ...r })).filter(r => first(r) <= day && !(r.until && day >= r.until) && !(still && r.acct === BILLS && r.date > stale.from));
  const moved = id => seen.filter(r => r.acct === id && !r.pending).reduce((sum, r) => sum + r.amount, 0);
  return { tags: [], recurring: [], categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: name === 'Transfer', exclude_from_budget: false, archived: false, is_group: false })),
    accounts: Object.entries(ID).map(([id, n]) => { const stamp = id === BILLS ? shown : when; return { id: n, ...({ [WEEKLY]: { mask: '5274' }, [SAVINGS]: { mask: '8391' } }[id] || {}), name: 'Invented ' + id, display_name: 'Invented ' + id, institution_name: 'Invented Bank', currency: 'cad', status: 'active',
      type: isCash(id) ? 'depository' : 'credit', subtype: isCash(id) || id === LOC ? 'checking' : 'credit card', limit: isCash(id) ? null : 20000,
      balance: ((OPEN[id] || 500) + (isCash(id) ? -1 : 1) * moved(id)).toFixed(2), balance_last_update: stamp, last_fetch: stamp, plaid_last_successful_update: stamp }; }),
    transactions: seen.map(r => ({ id: r.id, created_at: new Date(at(r.created || first(r), 9) - 6e5).toISOString(), date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.bank || r.payee, notes: r.notes || null,
      category_id: r.cat ? CATS[r.cat] : null, plaid_account_id: ID[r.acct], is_pending: r.pending === true, group_parent_id: null, status: 'reviewed', tag_ids: [], recurring_id: r.rec || null, plaid_metadata: null })) };
}
const payee = { [CARD]: 'TV123 TFR-TO C/C', [CARD2]: 'TV124 TFR-TO C/C', [PAY_DOWN]: 'CAN TIRE MC', [LOC]: 'HL125 TFR-TO INVENTED-LOC' };
// One payment: its debit and, but for `receipt: null`, what the card shows of it.
const pay = (card, amount, date, more = {}, { from = BILLS, receipt = {} } = {}) => [
  { acct: from, date, amount, payee: payee[card], cat: 'Transfer', notes: 'card payment: ' + NAMES[card], ...more },
  ...(receipt ? [{ acct: card, date, amount: -amount, payee: card === LOC ? 'HL125 TFR-FR INVENTED-LOC' : 'PAYMENT - THANK YOU', cat: 'Transfer', ...(more.from ? { from: more.from } : {}), ...receipt }] : [])];
const buy = (card, amount, date, more = {}) => ({ acct: card, date, amount, payee: 'Invented Market', cat: 'Groceries', ...more });

const identity = { schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [], rules: [{ eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: BILLS, direction: 'credit' }, { eventId: 'waste', atlasAccountId: BILLS, direction: 'debit', payeePattern: 'Invented Waste', lunchMoneyRecurringIds: ['7001'], requiredPostingEvidence: 'posted' }] };
require('../../../scripts/scoped-card-admission');
const driver = require('../refresh-household/driver')(ROOT, { identity });
driver.setMap(map);
async function play(rows, o = {}) {
  // `since`: the history opens earlier. `closes`: older periods, by their first day, saved on the payday after them; `then` ends the play sooner.
  const older = o.since ? every(o.since, Math.round((Date.parse(START) - Date.parse(o.since)) / 12096e5), {}).map(row => row.date) : [];
  const all = [...ALWAYS, ...older.flatMap(date => [{ ...ALWAYS[0], date }, { ...ALWAYS[7], date: next(date, 3) }]), ...rows], // A test may change the regular minimum on January 1 after both genuine December saves.
    step = (day, hour) => [household(o.minimumsAfterSave && (day > '2027-01-01' || day === '2027-01-01' && hour > 1)
      ? { ...o, minimums: o.minimumsAfterSave } : o), at(day, hour).toISOString(), snapshot(all, day, hour, o)];
  const pressed = driver.session(), timed = driver.session(), both = [pressed, timed];
  const surplus = (data, p) => driver.advise(data).payPeriodViews.find(v => v.start === PERIODS[p].start)?.stackSummary?.surplus?.amount ?? null;
  const saved = p => both.map(s => s.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === PERIODS[p].start).at(-1)?.publication.closeStackSurplus?.amount ?? 'not saved');
  const one = list => list.every(v => v === list[0]) ? list[0] : list;
  // The page of the household that refreshes; the timer's server reads the same day, but offers no save.
  const read = async (day, ...ps) => { await timed.refresh(...step(day, 12), 'ok', false); const { data } = await pressed.refresh(...step(day, 12)); return ps.map(p => surplus(data, p)); };
  const save = async (day, p) => { await pressed.refresh(...step(day, 1)); await timed.timed(...step(day, 0), PERIODS[p]); };
  const restart = () => both.forEach(s => s.restart());
  for (const start of o.closes || []) {
    const day = next(start, 14), period = { start, end: next(start, 13) };
    await pressed.refresh(...step(next(start, 13), 12)); await pressed.refresh(...step(day, 1)); await timed.timed(...step(day, 0), period);
  }
  await read('2026-12-17', 0); await save('2026-12-18', 0);
  const [ending] = await read('2026-12-31', 1);
  for (const day of o.saves || ['2027-01-01']) await save(day, 1);
  const originalDecember = () => both.map(s => s.rows.filter(r => { const c = JSON.parse(r.record).content; return c.kind === 'closing' && c.period.start === PERIODS[1].start; }).map(r => r.record));
  const beforeEdit = o.minimumsAfterSave && originalDecember();
  if (beforeEdit) for (const records of beforeEdit) {
    const record = records.length === 1 && JSON.parse(records[0]).content;
    const [account, day, amount] = o.minimums[0];
    if (record?.publication?.bills?.filter(row => row.id === account + '-min' && (row.scheduledDate || row.date) === '2026-12-' + day
        && row.planned === amount && row.actual === amount && row.status === 'PAID').length !== 1) throw Error('December saved its own exact minimum before the plan edit');
  }
  restart(); const arrived = await read(o.seen || '2027-01-05', 1, 2); restart();
  const last = await read('2027-01-14', 1, 2), ended = one([...saved(1), arrived[0], last[0]]);
  await save('2027-01-15', 2); restart();
  const later = await read(o.later || '2027-01-20', 1, 2), end = await read('2027-01-28', 1, 2, 3);
  await save('2027-01-29', 3);
  if (beforeEdit && JSON.stringify(beforeEdit) !== JSON.stringify(originalDecember())) throw Error('December archive bytes changed after plan edit');
  return { ending, ended, running: last[1], finished: one([...saved(2), later[1], end[1]]), after: [end[2], one(saved(3))], arrived: arrived[1] };
}
module.exports = { play, driver, pay, buy, BILLS, WEEKLY, SAVINGS, CARD, CARD2, PAY_DOWN, LOC };
