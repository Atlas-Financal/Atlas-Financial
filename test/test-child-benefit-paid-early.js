'use strict';
/* The monthly child benefit paid early. One deposit a month: it is income of the pay period it reached the bank in, once, and that month's
 * planned day adds nothing in any other period (the lead, Dec 22). The deposit can lie before the first day the ledger read reaches when
 * the later period is saved; it is then known from the 200-day read of the same refresh, or not at all, and nothing is guessed.
 * "Saved" here is the real refresh: live reading, its kept copy, the replay of that copy, then the writers (refresh and scheduled).
 * Invented household: pay 1,400 every second Friday (Dec 4, Dec 18, Jan 1, Jan 15), Budget 400, nothing spent, benefit 200 planned on the 20th.
 * By hand, Surplus: a period without the benefit 1,000 open and 1,400 finished, with it 1,200 and 1,600.
 * `node test/test-child-benefit-paid-early.js` */
const http = require('node:http'), { isDeepStrictEqual } = require('node:util');
if (!require('node:fs').existsSync(require('node:path').join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const Atlas = require('./release-replay/atlas'), F = require('../public/forecast'), Auto = require('../scripts/period-history-auto-capture');
const Helpers = require('./test-server-observation-memory');
const Live = require('../scripts/live-plan'), Memory = require('../scripts/server-observation-memory'), Observe = require('../scripts/provider-observe');
const { World, say, clock } = Atlas, { ACCOUNT, CATEGORIES, ACCOUNT_MAP } = World;
const PAY = ['2026-12-04', '2026-12-18', '2027-01-01', '2027-01-15'], ID = 'childBenefit';
delete ACCOUNT_MAP.savingsLinks;
ACCOUNT_MAP.mappings = ACCOUNT_MAP.mappings.filter(row => ['chequing-a', 'chequing-b', 'savings'].includes(row.canonical?.id)).map(row => ({ ...row, atlasRole: 'household-cash' }));
const OWN = ['bills', 'spend', 'savings'];

const category = name => CATEGORIES.find(row => row.name === name).id, day0 = '2026-06-05';
let id = 700000;
const row = (account, date, amount, payee, more = {}) => ({ id: ++id, date, amount: amount.toFixed(4), currency: 'cad', to_base: amount, payee, original_name: payee, notes: null, category_id: category(more.category || 'Income'),
  recurring_id: null, tag_ids: [], plaid_account_id: ACCOUNT[account].pid, manual_account_id: null, is_pending: more.pending === true, status: more.pending ? 'pending' : 'reviewed', is_group: false,
  group_parent_id: null, split_parent_id: null, is_split_parent: false, is_group_parent: false, source: 'plaid', created_at: date + 'T15:00:00.000Z', updated_at: date + 'T15:00:00.000Z' });
const pays = Array.from({ length: 17 }, (_, i) => row('bills', F.addDays(day0, 14 * i), -1400, 'Invented Employer PAY', { category: 'Payroll' }));
const benefit = (date, more = {}) => row(more.account || 'spend', date, -(more.amount || 200), 'INVENTED BENEFIT OFFICE', more);
const months = ['2026-07-20', '2026-08-20', '2026-09-18', '2026-10-20', '2026-11-20'].map(date => benefit(date));

const onDay = (rows, name, day) => 3000 - rows.filter(tx => tx.date <= day && tx.plaid_account_id === ACCOUNT[name].pid && !tx.is_pending).reduce((sum, tx) => sum + Number(tx.amount), 0);
let world = [];
// The bank: every row dated up to the day it is asked on. `late`: a row the ledger shows only from that day on.
async function bank() {
  let day = PAY[0], rows = [], cut = false, down = false; const starts = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1'), q = url.searchParams, at = url.pathname.replace(/^\/v2/, '');
    const send = body => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const seen = [...pays, ...months, ...rows].filter(tx => tx.date <= day && !(tx.late > day)).map(({ late, ...tx }) => tx);
    if (down) { res.writeHead(503); return res.end('{}'); }
    if (at === '/me') return send({ id: 1, account_id: 424242 });
    if (at === '/plaid_accounts') return send({ plaid_accounts: OWN.map(name => ({ id: ACCOUNT[name].pid, name: ACCOUNT[name].label, currency: 'cad', type: 'depository', status: 'active',
      balance: onDay(seen, name, day).toFixed(4),
      balance_last_update: day + 'T17:00:00.000Z', last_fetch: day + 'T17:00:00.000Z', last_import: day + 'T17:00:00.000Z' })) });
    if (at === '/manual_accounts') return send({ manual_accounts: [] });
    if (at === '/categories') return send({ categories: CATEGORIES });
    if (at === '/tags') return send({ tags: [] });
    if (at === '/recurring_items') return send({ recurring_items: [] });
    if (at === '/budgets/settings') return send({ budget_period_granularity: 'month', budget_period_quantity: 1, budget_period_anchor_date: '2026-01-01' });
    if (at === '/summary') return send({ aligned: false, categories: [] });
    if (at !== '/transactions') { res.writeHead(404); return res.end('{}'); }
    const from = q.get('start_date'), old = from && F.diffDays(from, day) > 150;
    if (from && !old) starts.push(from);
    if (old && cut) { res.writeHead(500); return res.end('{}'); }
    send({ transactions: seen.filter(tx => q.get('is_pending') === 'true' ? tx.is_pending : !from || tx.date >= from), has_more: false });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { base: 'http://127.0.0.1:' + server.address().port + '/v2', starts, day(value) { day = value; }, rows(value) { rows = value; world = [...pays, ...months, ...value]; }, cut(value) { cut = value; }, fail(value) { down = value; },
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}
const cycle = day => F.spendingCycle({ income: [{ id: 'payroll', frequency: 'biweekly', anchor: PAY[0], amount: 1400 }] }, day);
const before = day => cycle(F.addDays(cycle(day).start, -1)).start;
// The dated opening moves along with the read, so nothing older than the previous pay period is ever asked for because of it.
function canonical(day) {
  const asOf = F.addDays(before(day), -1), cash = OWN.map(name => ({ id: ACCOUNT[name].id, label: ACCOUNT[name].label, value: onDay(world, name, asOf), evidenceDate: asOf, confidence: 'confirmed' }));
  return { meta: { asOf, title: 'Invented household' }, accounts: [], debts: [], revolvingExtra: [], plan: { opening: { asOf, representedEvents: [] }, windowDays: 60,
    defaults: { targetBuffer: 0, extraDebtMonthly: 0 }, startingCash: { breakdown: cash }, bills: [], obligations: [], commitments: [], groups: [], funding: { options: [] },
    income: [{ id: 'payroll', label: 'Invented salary', frequency: 'biweekly', anchor: PAY[0], amount: 1400, confidence: 'confirmed' },
      { id: ID, label: 'Invented benefit', frequency: 'monthly', day: 20, amount: 200, confidence: 'confirmed' }],
    budget: { categories: [{ id: 'groceries', label: 'Groceries', class: 'essential', plannedPayday: 400, confidence: 'confirmed', from: ['Groceries'] }] } } };
}
// Figures: income / Surplus / the benefit's rows, each with its date and what was received.
const figures = view => view ? [view.incomeTotal ?? null, view.stackSummary?.surplus?.amount ?? view.closeStackSurplus?.amount ?? null,
  (view.income || []).filter(r => r.id === ID).map(r => `${r.date.slice(5)} ${r.actual == null ? 'plan' : Math.abs(r.actual)}`).join(' + ') || 'none'].join(' / ') : 'not shown';
const shown = (data, day) => { const list = F.recommend(data.plan, day, F.budgetRecommendInputs(data)).payPeriodViews, view = start => figures(list.find(view => view.start === start));
  // Every line of 200 received in December, whatever its name, in every period the page shows.
  view.lines = list.flatMap(p => (p.income || []).filter(r => Math.abs(r.actual ?? 0) === 200 && r.date > '2026-11-30').map(r => `${r.date.slice(5)}${r.date < p.start || r.date > p.end ? ' in ' + p.start : ''}`)).join(' + '); return view; };
const saved = (store, start) => { const record = store.rows.filter(r => r.content.kind === 'closing' && r.content.period.start === start).at(-1);
  return record ? figures(record.content.publication) + ' / ' + record.content.closingState : 'not saved'; };

// One household from its first reading on. read: a refresh of that day as the server makes it. restart: a new server over the same archive.
// scheduled: the period close the server saves by itself, with a refresh of its own.
async function household(rows, run) {
  const feed = await bank(), store = Atlas.archive(); let server = Atlas.server(feed.base, store);
  feed.rows(rows);
  store.onLoss = () => () => {}; store.claimWindow = async () => true;
  const at = day => { feed.day(day); feed.starts.length = 0; };
  try {
    return await run({ feed, store, restart() { server = Atlas.server(feed.base, store); },
      async read(day, more) { at(day); const { data } = await server.read(day, { canonical: canonical(day), ...more }); return data ? shown(data, day) : () => 'no picture'; },
      async server(day, evidence) { at(day); clock.set(day + 'T22:00:00.000Z'); let check = null;
        const data = await Live.applyForServer(canonical(day), { ...Helpers.environment(feed.base), ATLAS_LIVE_OVERLAY_NOW: day + 'T22:00:00.000Z', ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(ACCOUNT_MAP) },
          { ...(evidence ? { evidence } : {}), onObservation: value => { check = value; } });
        return { data, check, view: shown(data, day) }; },
      async scheduled(day) { at(day); clock.set(day + 'T22:00:00.000Z'); const { start, end } = cycle(F.addDays(cycle(day).start, -1));
        const env = { ...Helpers.environment(feed.base), ATLAS_LIVE_OVERLAY_NOW: day + 'T22:00:00.000Z', ATLAS_PROVIDER_ACCOUNT_MAP_JSON: JSON.stringify(ACCOUNT_MAP) };
        return (await Auto.runOnce({ canonical: canonical(day), env, period: { start, end }, windowStart: day + 'T21:00:00.000Z', now: () => new Date(day + 'T22:00:00.000Z'), openStore: async () => store })).closing; } });
  } finally { await feed.close(); }
}
const [DEC4, DEC18, JAN1, JAN15] = PAY, NONE = '1400 / 1000 / none', OVER = '1400 / 1400 / none', FINAL = ' / complete-at-capture';
const cases = [], check = (name, run) => cases.push([name, run]);

// 1. Every day of the deposit: which period has it, and what the two periods read, open, finished, saved and opened again after a restart.
//    [deposited, Dec 4 to 17 once over, Dec 18 to 31 open on Dec 23, Dec 18 to 31 over]
for (const [when, older, open, over] of [
  ['2026-12-01', OVER, NONE, OVER], ['2026-12-04', '1600 / 1600 / 12-04 200', NONE, OVER], ['2026-12-11', '1600 / 1600 / 12-11 200', NONE, OVER], ['2026-12-17', '1600 / 1600 / 12-17 200', NONE, OVER],
  ['2026-12-18', OVER, '1600 / 1200 / 12-20 200', '1600 / 1600 / 12-20 200'], ['2026-12-20', OVER, '1600 / 1200 / 12-20 200', '1600 / 1600 / 12-20 200'],
  ['2026-12-22', OVER, '1600 / 1200 / 12-20 200', '1600 / 1600 / 12-20 200']])
  check('deposited ' + when, is => household([benefit(when)], async h => {
    if (when < DEC18) { const early = await h.read(when < DEC4 ? DEC4 : when); is('Dec 18 to 31, still to come', early(DEC18) === 'not shown' ? NONE : early(DEC18), NONE); }
    is('Dec 4 to 17 on Dec 18', (await h.read(DEC18))(DEC4), older); is('Dec 4 to 17, saved', saved(h.store, DEC4), older + FINAL);
    const mid = await h.read('2026-12-23'); is('Dec 18 to 31 on Dec 23', mid(DEC18), open); is('Jan 1 to 14 on Dec 23', mid(JAN1), NONE); is('lines of 200 on Dec 23', mid.lines, when < DEC18 ? when.slice(5) : '12-20');
    await h.read('2026-12-31'); // seen on its last day: nothing can have gone unseen, so Jan 2 saves (scripts/period-open-rows.js)
    const next = await h.read('2027-01-02'); is('the ledger read on Jan 2 starts on', [...new Set(h.feed.starts)].join(), DEC18);
    is('Dec 18 to 31, saved on Jan 2', saved(h.store, DEC18), over + FINAL); is('Dec 18 to 31 on Jan 2', next(DEC18), over); is('Jan 1 to 14 on Jan 2', next(JAN1), NONE); is('lines of 200 on Jan 2', next.lines, when < DEC18 ? when.slice(5) : '12-20');
    h.restart();
    const later = await h.read('2027-01-03'); is('Dec 4 to 17, opened again', later(DEC4), older); is('Dec 18 to 31, opened again', later(DEC18), over);
  }));
check('not deposited yet: planned as today', is => household([], async h => { is('Dec 18 to 31 on Dec 19', (await h.read('2026-12-19'))(DEC18), '1600 / 1200 / 12-20 plan'); }));
check('January has its own deposit; that of Dec 11 never pays it', is => household([benefit('2026-12-11'), benefit('2027-01-20')], async h => {
  is('Jan 15 to 28 on Jan 2', (await h.read('2027-01-02'))(JAN15), '1600 / 1200 / 01-20 plan');
  await h.read('2027-01-14'); const before = await h.read('2027-01-16'); is('Jan 15 to 28 on Jan 16', before(JAN15), '1600 / 1200 / 01-20 plan'); is('Jan 1 to 14, saved', saved(h.store, JAN1), OVER + FINAL);
  is('Jan 15 to 28 on Jan 21', (await h.read('2027-01-21'))(JAN15), '1600 / 1200 / 01-20 200');
  await h.read('2027-01-28'); await h.read('2027-01-30'); is('Jan 15 to 28, saved', saved(h.store, JAN15), '1600 / 1600 / 01-20 200' + FINAL); }));

// 2. The later period is right whatever the archive holds of the earlier one.
check('nothing saved before: first reading on Jan 2', is => household([benefit('2026-12-11')], async h => {
  is('Dec 18 to 31 on Jan 2', (await h.read('2027-01-02'))(DEC18), OVER); is('Dec 18 to 31, saved', saved(h.store, DEC18), OVER + FINAL); }));
check('Dec 4 to 17 saved without it', is => household([{ ...benefit('2026-12-11'), late: '2026-12-22' }], async h => {
  await h.read(DEC18); is('Dec 4 to 17, saved', saved(h.store, DEC4), OVER + FINAL);
  is('Dec 18 to 31 on Dec 23', (await h.read('2026-12-23'))(DEC18), NONE); await h.read('2026-12-31');
  is('Dec 18 to 31 on Jan 2', (await h.read('2027-01-02'))(DEC18), OVER); is('Dec 18 to 31, saved', saved(h.store, DEC18), OVER + FINAL); }));
check('Dec 4 to 17 first saved on Dec 28', is => household([benefit('2026-12-11')], async h => {
  is('Dec 18 to 31 on Dec 28', (await h.read('2026-12-28'))(DEC18), NONE); is('Dec 4 to 17, saved', saved(h.store, DEC4), '1600 / 1600 / 12-11 200' + FINAL); }));
check('the close the server saves by itself', is => household([benefit('2026-12-11')], async h => {
  is('Dec 18', await h.scheduled('2026-12-19'), 'appended'); is('Dec 4 to 17, saved', saved(h.store, DEC4), '1600 / 1600 / 12-11 200' + FINAL);
  is('Jan 2', await h.scheduled('2027-01-02'), 'appended'); is('Dec 18 to 31, saved', saved(h.store, DEC18), OVER + FINAL); }));
check('the kept copy: same picture, no history needed, an older copy still reads, a wrong one is refused', is => household([benefit('2026-12-11')], async h => {
  const live = await h.server('2027-01-02'), kept = live.check.evidence.payload;
  is('Dec 18 to 31, live', live.view(DEC18), OVER); is('rows from before the read', kept.transactions.filter(tx => tx.date < DEC18).map(tx => tx.date).join(), '2026-12-11');
  is('the 200-day history in the copy', kept.amountHistory === undefined, true); is('ledger reads', h.feed.starts.join(), DEC18);
  h.feed.fail(true);
  const again = await h.server('2027-01-02', live.check.evidence); is('the copy read again', isDeepStrictEqual(again.data, live.data), true);
  // A copy kept before this rule holds no such row: it is read as before, with nothing guessed.
  const older = await h.server('2027-01-02', { ...live.check.evidence, payload: { ...kept, transactions: kept.transactions.filter(tx => tx.date >= DEC18) } });
  is('an older copy', older.data.liveOverlay.applied + ' ' + older.view(DEC18), 'true 1600 /  / 12-20 plan');
  // A copy that lost the row does not give the live picture back: no evidence, so nothing to save from.
  h.feed.fail(false); const whole = Memory.sourceInputs;
  Memory.sourceInputs = payload => { const inputs = whole(payload); return { ...inputs, transactions: inputs.transactions.filter(tx => tx.date >= DEC18) }; };
  try { is('a copy without the row', (await h.server('2027-01-02')).check.evidence, null); } finally { Memory.sourceInputs = whole; } }));

// 3. What cannot be seen is not guessed, and what is not the benefit is not taken for it: the planned day stays open, as today.
const OPEN = '1600 / 1200 / 12-20 plan';
// Without that read there is no reading (#2798), exactly as without the rows: the picture of Dec 23 stays, or none on a first start. Nothing is
// saved, and the next whole reading is right. Before, a first start showed 1,600 with the benefit still planned, and called that current.
check('the 200-day read is cut short', is => household([benefit('2026-12-11')], async h => {
  const seen = async stop => { stop(true); const view = await h.read('2027-01-02'); stop(false); return view(DEC18); };
  is('a first start', await seen(h.feed.cut), 'no picture'); is('a first start without the rows', await seen(h.feed.fail), 'no picture');
  h.restart(); await h.read('2026-12-23'); await h.read('2026-12-31');
  is('Dec 18 to 31 on Jan 2 as without the rows', await seen(h.feed.cut), await seen(h.feed.fail)); is('Dec 18 to 31, saved', saved(h.store, DEC18), 'not saved');
  is('Dec 18 to 31 on Jan 3', (await h.read('2027-01-03'))(DEC18), OVER); is('Dec 18 to 31, saved on Jan 3', saved(h.store, DEC18), OVER + FINAL); }));
// The same, and ten days without any reading, from Dec 24 to Jan 2. Nobody can say what came and went at the end of the period, so the save waits until the bank
// has delivered on five more days (scripts/period-open-rows.js). The page has the figure from the first reading on, and that figure is what is saved.
check('the 200-day read is cut short after ten days without a reading', is => household([benefit('2026-12-11')], async h => {
  const { LIMIT_DAYS } = require('../scripts/period-open-rows'), saves = F.addDays('2027-01-03', LIMIT_DAYS);
  await h.read('2026-12-23'); h.feed.cut(true); await h.read('2027-01-02'); h.feed.cut(false); is('Dec 18 to 31, saved on Jan 2', saved(h.store, DEC18), 'not saved');
  for (let day = '2027-01-03'; day <= F.addDays(saves, 1); day = F.addDays(day, 1)) {
    is('Dec 18 to 31 on ' + day, (await h.read(day))(DEC18), OVER); is('Dec 18 to 31, saved by ' + day, saved(h.store, DEC18), day < saves ? 'not saved' : OVER + FINAL); }
  is('one record', h.store.rows.filter(r => r.content.kind === 'closing' && r.content.period.start === DEC18).length, 1); }));
// And with one ordinary reading on the last day the period is saved by the first reading after it, as before this wait: the same day, the same figure.
check('one reading on the last day, then the first after payday', is => household([benefit('2026-12-11')], async h => {
  await h.read('2026-12-23'); await h.read('2026-12-31'); is('Dec 18 to 31, saved on Dec 31', saved(h.store, DEC18), 'not saved');
  is('Dec 18 to 31 on Jan 2', (await h.read('2027-01-02'))(DEC18), OVER); is('Dec 18 to 31, saved on Jan 2', saved(h.store, DEC18), OVER + FINAL); }));
// An earlier reading's own picture of the period stays up, still open and with the benefit planned; nothing is saved.
for (const [name, rows] of [['another amount', [benefit('2026-12-11', { amount: 190 })]], ['another account', [benefit('2026-12-11', { account: 'bills' })]],
  ['pending', [benefit('2026-12-11', { pending: true })]], ['the month before', [benefit('2026-11-30')]]])
  check(name + ' is not it', is => household(rows, async h => { is('Dec 18 to 31 on Dec 19', (await h.read('2026-12-19'))(DEC18), OPEN);
    is('Dec 18 to 31 on Jan 2', (await h.read('2027-01-02'))(DEC18), OPEN); is('Dec 18 to 31, saved', saved(h.store, DEC18), 'not saved'); }));
// What joins the reading from the 200-day history: that one deposit, and only while its planned day is in the open or the previous pay period.
check('nothing else joins the reading', is => {
  const sent = benefit('2026-12-11'), plan = canonical('2027-01-02').plan, whole = { startDate: '2026-06-16', endDate: '2027-01-02', complete: true, truncated: false, hasMore: false };
  const joined = ({ rows = [sent], window = {}, stream = {}, day = '2027-01-02', from = DEC18 } = {}) => Observe.withEarlierBenefitDeposits({ fetchedAt: day + 'T22:00:00.000Z', transactions: [], transactionWindow: { startDate: from },
    amountHistory: { transactions: rows, transactionWindow: { ...whole, ...window } } }, { ...plan, income: plan.income.map(row => row.id === ID ? { ...row, ...stream } : row) }, ACCOUNT_MAP).transactions.map(tx => tx.date.slice(5)).join();
  is('its deposit', joined(), '12-11'); is('on the 1st', joined({ rows: [benefit('2026-12-01')] }), '12-01'); is('two of them, so that neither is taken for it', joined({ rows: [sent, benefit('2026-12-14')] }), '12-11,12-14');
  is('the month before', joined({ rows: [benefit('2026-11-30')] }), ''); is('another amount', joined({ rows: [benefit('2026-12-11', { amount: 190 })] }), ''); is('another account', joined({ rows: [benefit('2026-12-11', { account: 'bills' })] }), '');
  is('pending', joined({ rows: [benefit('2026-12-11', { pending: true })] }), ''); is('money out', joined({ rows: [benefit('2026-12-11', { amount: -200 })] }), ''); is('pay and purchases', joined({ rows: pays }), '');
  is('inside the ledger read', joined({ from: DEC4 }), ''); is('planned two periods ago', joined({ day: '2027-01-16', from: JAN1 }), ''); is('not monthly', joined({ stream: { frequency: 'biweekly', anchor: '2026-12-20' } }), '');
  is('another stream', joined({ stream: { id: 'otherIncome' } }), ''); for (const window of [{ complete: false }, { truncated: true }, { hasMore: true }]) is('history ' + Object.keys(window), joined({ window }), ''); });
check('two deposits in one month: neither is taken', is => household([benefit('2026-12-11'), benefit('2026-12-20')], async h => {
  is('Dec 18 to 31 on Dec 23', (await h.read('2026-12-23'))(DEC18), OPEN);
  is('Dec 18 to 31 on Jan 2', (await h.read('2027-01-02'))(DEC18), OPEN); is('Dec 18 to 31, saved', saved(h.store, DEC18), 'not saved'); }));

(async () => {
  let failures = 0, checks = 0; const only = process.argv[2], part = (process.argv[3] || '1/1').split('/').map(Number);
  for (const [i, [name, run]] of cases.filter(([name]) => !only || name.includes(only)).entries()) { if (i % part[1] !== part[0] - 1) continue; const wrong = [];
    await run((where, got, want) => { checks++; if (got !== want) wrong.push(`${where}: ${got} for ${want}`); });
    if (wrong.length) failures++; say(`  ${wrong.length ? 'FAIL' : 'PASS'}  ${name}${wrong.map(line => '\n        ' + line).join('')}`); }
  say(failures ? `\n${failures} cases FAILED` : `\nAll ${checks} checks passed`); process.exit(failures ? 1 : 0);
})().catch(error => { say(error.stack); process.exit(1); });
