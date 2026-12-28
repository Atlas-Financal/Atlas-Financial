'use strict';
/* #2654: a bill its rule knows by the payee alone, paid a few days off its date, with the exact note "bill paid: <the bill's name>".
 * The note read as another bill's, so the payment came off as spending and the bill came off again. It comes off once; a real second
 * payment still counts, noted or not, before or after payday. Through the real refresh, the page and both savers, each in its own household.
 * Invented household, by hand: pay 2,000 each payday, groceries planned 400 and 320 spent in December, none in January, one bill of 180.
 *   December running  2,000 - 180 - 400 = 1,420    finished 2,000 - 180 - 320 = 1,500    with a second payment of 180: 1,320 and 1,320
 *   January  finished 2,000, or 1,820 with one payment or bill of 180 in it
 * `node test/test-early-bill-own-note.js [part of a name]` */
const assert = require('node:assert/strict'), path = require('node:path');
require('../scripts/scoped-card-admission');
const bill = (eventId, payeePattern) => ({ eventId, payeePattern, atlasAccountId: 'chequing-a', direction: 'debit' });
const driver = require('./lib/refresh-household/driver')(path.join(__dirname, '..'), { identity: {
  schema: 'atlas-provider-transaction-identity/v1', billPaymentPayees: [],
  rules: [{ eventId: 'payroll', payeePattern: 'Invented Employer', atlasAccountId: 'chequing-a', direction: 'credit' },
    bill('hydro', 'Invented Hydro Co'), bill('internet', 'Invented Internet Co')],
} });
const START = '2026-10-23', PERIODS = [{ start: '2026-12-18', end: '2026-12-31' }, { start: '2027-01-01', end: '2027-01-14' }];
const PAYDAYS = [START, '2026-11-06', '2026-11-20', '2026-12-04', '2026-12-18', '2027-01-01', '2027-01-15'];
const CASH = { 'chequing-a': 1001, 'chequing-b': 1002, savings: 1003 };
const CATS = { Groceries: 501, Payroll: 507, Utilities: 510 };
const OPEN = 9000;
driver.setMap({ schema: 'atlas-provider-account-map/v1', provider: 'lunchmoney', scope: 'live',
  mappings: Object.entries(CASH).map(([id, n]) => ({ providerAccountId: String(n), canonical: { collection: 'cash', id }, atlasRole: 'household-cash' })) });
const at = (day, hour) => new Date(Date.parse(day + 'T00:00:00Z') + (hour + 8) * 3600000);

function household(bills, opened) {
  return () => ({ meta: { asOf: opened, title: 'Invented household 2654' }, accounts: [], revolvingExtra: [], debts: [],
    plan: { opening: { asOf: opened, representedEvents: [] }, windowDays: 28, defaults: { targetBuffer: 0, extraDebtMonthly: 0 },
      startingCash: { breakdown: Object.keys(CASH).map(id => ({ id, label: 'Invented ' + id, value: OPEN, evidenceDate: opened, confidence: 'confirmed' })) },
      income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: START, amount: 2000, confidence: 'confirmed' }],
      bills: bills.map(([id, label, amount, day]) => ({ id, label, amount, day, payee: label, frequency: 'monthly', confidence: 'confirmed', payingAccount: 'chequing-a' })),
      obligations: [], commitments: [], groups: [], funding: { options: [] },
      budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 400, confidence: 'confirmed', from: ['Groceries'] }] } } });
}
function ledger(rows, day, hour) {
  const when = new Date(at(day, hour) - 600000).toISOString();
  const seen = rows.filter(r => day >= (r.from || r.date) && !(r.gone && day >= r.gone));
  const moved = id => seen.filter(r => r.acct === id && !r.pending).reduce((sum, r) => sum + r.amount, 0);
  return { tags: [], recurring: [],
    categories: Object.entries(CATS).map(([name, id]) => ({ id, name, is_income: name === 'Payroll', exclude_from_totals: false, exclude_from_budget: false, archived: false, is_group: false })),
    accounts: Object.entries(CASH).map(([id, n]) => ({ id: n, name: 'Invented ' + id, display_name: 'Invented ' + id, type: 'depository', subtype: 'checking',
      balance: (OPEN - moved(id)).toFixed(2), limit: null, currency: 'cad', institution_name: 'Invented Bank', balance_last_update: when, last_fetch: when, plaid_last_successful_update: when, status: 'active' })),
    transactions: seen.map(r => ({ id: r.id, date: r.date, amount: r.amount.toFixed(4), currency: 'cad', payee: r.payee, original_name: r.payee,
      notes: (r.notedFrom && day < r.notedFrom ? null : r.notes) || null, category_id: CATS[r.cat], plaid_account_id: CASH[r.acct], is_pending: r.pending === true, group_parent_id: null,
      pending_transaction_id: r.predecessor ?? null, status: r.pending ? 'pending' : 'reviewed', tag_ids: [], recurring_id: null,
      plaid_metadata: r.plaid ? { transaction_id: r.plaid, pending_transaction_id: r.pplaid || null, pending: r.pending === true } : null })) };
}
const row = (id, date, amount, payee, cat, more = {}) => ({ id, acct: 'chequing-a', date, amount, payee, cat, ...more });
const HYDRO = 'Invented Hydro Co', NET = 'Invented Internet Co', NOTE = 'bill paid: ' + HYDRO;
let next = 900;
const paid = (date, notes = null, more = {}) => row(++next, date, 180, HYDRO, 'Utilities', { notes, ...more });
const two = n => String(n).padStart(2, '0');

const RUN = ['2026-12-30', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-15'];
async function play(rows, { due = 20, history = true, days = RUN, bills = [['hydro', HYDRO, 180, due]], restart = false, opened = START } = {}) {
  const past = history ? bills.flatMap(([, label, amount, day], b) => ['2026-11', '2026-12'].map(m => `${m}-${two(m === '2026-11' ? Math.min(day, 30) : day)}`)
    .filter(d => d >= START && d < '2026-12-15').map((d, i) => row(200 + 10 * b + i, d, amount, label, 'Utilities'))) : [];
  const all = [...PAYDAYS.map((d, i) => row(100 + i, d, -2000, 'Invented Employer', 'Payroll')),
    row(300, '2026-12-22', 320, 'Invented Market', 'Groceries', { acct: 'chequing-b' }), ...past, ...rows];
  const canonical = household(bills, opened), out = {};
  for (const saver of ['refresh', 'timer']) {
    const session = driver.session(), pages = [], saves = [[], []];
    for (const day of days) {
      const step = hour => [canonical(), at(day, hour).toISOString(), ledger(all, day, hour)];
      if (restart) session.restart();
      const { data } = await session.refresh(...step(12), 'ok', saver === 'refresh');
      const ended = PERIODS.filter(p => p.end < day).at(-1);
      if (saver === 'timer' && ended) await session.timed(...step(12.2), ended);
      const views = driver.advise(data).payPeriodViews;
      pages.push(PERIODS.map(p => views.find(v => v.start === p.start)?.stackSummary?.surplus?.amount ?? null));
      PERIODS.forEach((p, i) => saves[i].push(session.rows.map(r => JSON.parse(r.record).content).filter(c => c.kind === 'closing' && c.period.start === p.start)
        .map(c => c.publication.closeStackSurplus?.amount ?? null)));
    }
    out[saver] = { pages, saves };
  }
  return out;
}

const D = day => '2026-12-' + day, J = day => '2027-01-' + day;
// The first page (December 30 unless `days` says otherwise), then both periods finished: the page of Jan 15 and the one save of each, alike in both households.
async function check(rows, running, december, january, opts) {
  for (const [saver, { pages, saves }] of Object.entries(await play(rows, opts))) {
    assert.deepEqual({ running: pages[0][0], page: pages.at(-1), saved: saves.map(list => list.at(-1)) },
      { running, page: [december, january], saved: [[december], [january]] }, saver);
  }
}
const pending = (date, notes, more) => paid(date, notes, { pending: true, plaid: 'P' + next, ...more });
const posted = (date, notes, copy, from) => paid(date, notes, { plaid: 'B' + next, pplaid: copy.plaid, from });

const tests = {
  async 'noted, one or two days early or late: once'() {
    for (const day of [18, 19, 21, 22]) await check([paid(D(day), NOTE)], 1420, 1500, 2000);
  },
  async 'noted by the id of the bill'() { await check([paid(D(18), 'bill paid: hydro')], 1420, 1500, 2000); },
  async 'noted five days early in its own pay period'() { await check([paid(D(20), NOTE)], 1420, 1500, 2000, { due: 25 }); },
  // The payment before it is older than the plan's opening: only the longer bill history has it, and the kept copy of a reading does not.
  async 'noted three or five days early, the bill last paid before the opening'() {
    for (const day of [20, 22]) for (const restart of [false, true]) {
      await check([paid(D(day), NOTE)], 1420, 1500, 2000, { due: 25, opened: '2026-12-04', restart, days: [D(30), J('01'), J('14'), J('15'), J('16')] });
    }
  },
  async 'noted, a first payment with no earlier ones: the note is the proof'() { await check([paid(D(18), NOTE)], 1420, 1500, 2000, { history: false }); },
  async 'noted, after a restart before every reading'() { await check([paid(D(18), NOTE)], 1420, 1500, 2000, { restart: true, days: [D(30), J('01'), J('14'), J('15'), J('16')] }); },
  async 'noted, pending on December 30 and posted January 2'() {
    const copy = pending(D(30), NOTE, { gone: J('02') });
    await check([copy, posted(D(30), NOTE, copy, J('02'))], 1420, 1500, 2000, { due: 31 });
  },
  async 'noted, beside a fee of 15 at the same payee: 1,500 - 15'() {
    await check([paid(D(18), NOTE), row(801, D(18), 15, HYDRO, 'Utilities')], 1420, 1485, 2000);
  },
  async 'two bills of 180 on one day, each with its own note: 2,000 - 360 - 320'() {
    await check([paid(D(18), NOTE), row(802, D(18), 180, NET, 'Utilities', { notes: 'bill paid: ' + NET })], 1240, 1320, 2000,
      { bills: [['hydro', HYDRO, 180, 20], ['internet', NET, 180, 20]] });
  },
  // The case that broke the first repair: main is right here and stays so.
  async 'noted, and a second payment without a note on another day'() {
    for (const day of [18, 19, 20, 21, 22]) await check([paid(D(18), NOTE), paid(D(day))], 1320, 1320, 2000);
  },
  async 'due January 1, noted December 30, a second one January 2, both there at the first save: as before'() {
    // One payment in each period, whichever is the bill: 2,000 - 320 - 180 and 2,000 - 180.
    await check([paid(D(30), NOTE), paid(J('02'))], 1500, 1500, 1820, { due: 1, days: [J('02'), J('03'), J('15')] });
  },
  async 'due December 31, noted December 30, a second one January 2: January pays its own'() {
    // December is saved on January 1 with the noted payment, so the bill may not move to the January one.
    await check([paid(D(30), NOTE), paid(J('02'))], 1420, 1500, 1820, { due: 31 });
    await check([paid(D(26), NOTE), paid(J('02'))], 1420, 1500, 1820, { due: 31 });
    await check([paid(D(30), NOTE, { amount: 175 }), paid(J('02'))], 1425, 1505, 1820, { due: 31 });
  },
  async 'noted, a little less or more than planned: what was paid'() {
    await check([paid(D(18), NOTE, { amount: 175 })], 1425, 1505, 2000);
    await check([paid(D(18), NOTE, { amount: 200 })], 1400, 1480, 2000);
  },
  async 'control: two noted payments of one bill settle nothing, also when a third follows in January'() {
    // As before: the bill of December counts beside both once December is finished, until the January payment stands for it.
    await check([paid(D(29), NOTE), paid(D(30), NOTE), paid(J('02'))], 1320, 1140, 2000, { due: 31 });
  },
  async 'due December 31, noted December 30, a second one pending over payday: both in December'() {
    const copy = pending(D(31), null, { gone: J('02') });
    await check([paid(D(30), NOTE), copy, posted(D(31), null, copy, J('02'))], 1420, 1320, 2000, { due: 31 });
  },
  async 'due January 1, noted December 30: January pays it'() { await check([paid(D(30), NOTE)], 1600, 1680, 1820, { due: 1 }); },
  async 'control: without a note'() { await check([paid(D(18))], 1420, 1500, 2000); },
  // What proves nothing keeps the cautious figure: the payment and the bill both count.
  async 'control: a note naming another bill, a second name, an item note, a withdrawn note'() {
    for (const notes of ['bill paid: ' + NET, NOTE + '; item: internet', 'item: ' + HYDRO, NOTE + '\nbill not verified']) {
      await check([paid(D(18), notes)], 1420, 1320, 2000);
    }
  },
  async 'control: a name two bills bear, and half of the bill'() {
    await check([paid(D(18), NOTE)], 1240, 1140, 2000, { bills: [['hydro', HYDRO, 180, 20], ['internet', HYDRO, 180, 28]] });
    await check([paid(D(18), NOTE, { amount: 90 })], 1410, 1410, 2000); // 2,000 - 180 - 320 - 90: the other half may still come (#2540)
  },
};
(async () => {
  await driver.ready;
  await play([], { days: [D(30)] }); // the first reading of a process is not read by any case
  const part = process.argv[2] || '';
  let failed = 0;
  for (const [name, run] of Object.entries(tests)) {
    if (!name.includes(part)) continue;
    try { await run(); console.log('  PASS  ' + name); } catch (error) { failed++; console.log('  FAIL  ' + name + '\n' + (error.message || error)); }
  }
  driver.close();
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
