'use strict';
/* A saved pay period in which a bill cost more than its plan keeps its Bills figure: household bills only, with the mortgage on its own
 * line (Manual pages 21 and 22, Amendment 3.1-1). The bills load counted that bill at what posted, so the saved rows add up the same way.
 *
 * Invented world: pay period Oct 9 to Oct 22, income 1,400. Planned: phone 88, water 49.50, gym 30, mortgage 500. By hand:
 *   as planned 88 + 49.50 + 30 = 167.50;  phone 95: 174.50;  phone 95 and water 60: 185;  water 40, noted as the whole bill: 158;
 *   phone 95 and that water 40: 165;  mortgage 510: the bills stay 167.50, the mortgage line is 510.
 * Saved by both ways of saving through the PostgreSQL store's own append, read back from it, and shown on the page.
 * `node test/test-saved-bills-above-plan.js`
 */
const test = require('node:test'), assert = require('node:assert/strict');
const { whole } = require('./lib/whole-dollars');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
if (!fs.existsSync(path.join(__dirname, '..', '.git'))) Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: 'a'.repeat(40) });
const { H, household, archive, visit, clockOf } = require('./fixtures/saved-history-household');
const Auto = require('../scripts/period-history-auto-capture'), Live = require('../scripts/live-plan'), F = require('../public/forecast');
const sandbox = { window: {}, location: { search: '' }, URLSearchParams, Intl, Map, Number, String, Object, Array, JSON, Math, console };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'stack-shell.js'), 'utf8'), sandbox);
globalThis.StackBlocks = { ...sandbox.window.StackBlocks, register: () => {} };
const waterfall = require('../public/stack-waterfall.js');

const PERIOD = { start: '2026-10-09', end: '2026-10-22' }, PAYDAY = '2026-10-23';
const PLAN = { phone: [12, 88], water: [14, 49.5], gym: [16, 30], mortgage: [13, 500] };
// What posted for each bill: an amount, [amount, note], or null for a bill nobody paid.
const world = paid => household({ day: PAYDAY, tweak: w => {
  const terms = id => ({ id, label: 'Invented ' + id, frequency: 'monthly', day: PLAN[id][0], amount: PLAN[id][1], confidence: 'confirmed', payingAccount: 'chequing-a' });
  w.bills = ['phone', 'water', 'gym'].map(id => ({ ...terms(id), payee: 'Invented ' + id + ' co', rule: { lunchMoneyItemNames: ['Invented ' + id] } }));
  w.obligations = [{ ...terms('mortgage'), debtId: 'mortgage', effect: 'payment' }];
  w.debts = [{ id: 'mortgage', label: 'Invented mortgage', structure: 'Mortgage', secured: true, balance: 50000, rate: 5, evidenceDate: PERIOD.start }];
  w.identityRules.push({ eventId: 'mortgage', payeePattern: 'Invented mortgage co', atlasAccountId: 'chequing-a', direction: 'debit',
    lunchMoneyItemNames: ['Invented mortgage'] });
  for (const id of Object.keys(PLAN)) {
    const [amount, more] = [paid[id] === undefined ? PLAN[id][1] : paid[id]].flat();
    if (amount) w.transactions.push(H.lm({ date: '2026-10-' + PLAN[id][0], amount, account: 'chequing-a', category: 'Utilities',
      payee: 'Invented ' + id + ' co', notes: 'bill paid: Invented ' + id + (more || '') }));
  }
} });
const VERIFIED = '\nbill verified';

const view = (x, saved = []) => { const { data } = Live.fromObservation(x);
  return F.recommend(data.plan, PAYDAY, { ...F.budgetRecommendInputs(data), periodHistory: saved }).payPeriodViews.find(row => row.start === PERIOD.start); };
const line = (shown, row) => { const part = waterfall.html({ data: { debts: [], accounts: [] }, recommendation: { payPeriodViews: [shown] }, selectedPeriodKey: shown.start }, {}).split('data-row="' + row + '"');
  return part.length === 2 ? ('<' + part[1].split(/<\/li>|<ul/)[0]).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : null; };
// Paid and total of the Bills head, and the mortgage, of a saved period.
const head = shown => { const { paid, total, mortgage } = shown.stackSummary.bills.atClose; return [paid, total, mortgage ?? null]; };
async function save(x) {
  const books = [archive(), archive()], now = clockOf(x);
  const timed = await Auto.runOnce({ canonical: structuredClone(x.data), period: PERIOD, windowStart: x.payload.fetchedAt, now, openStore: async () => books[0].store,
    buildInput: (data, payload) => ({ ...structuredClone(x), data, payload }), observe: async () => ({ qualified: true, evidence: { payload: structuredClone(x.payload) } }) });
  const refresh = await visit(x, books[1]);
  assert.deepEqual([timed.closing, refresh.closing], ['appended', 'appended']);
  return Promise.all(books.map(async ({ store }) => {
    const { revisionId } = (await store.read()).find(row => row.kind === 'closing' && row.period.start === PERIOD.start);
    return store.read({ revisionId });
  }));
}

for (const [what, paid, figures, mortgage = 500] of [
  ['every bill at its plan', {}, [167.5, 167.5]],
  ['one bill above its plan', { phone: 95 }, [174.5, 174.5]],
  ['two bills above their plans', { phone: 95, water: 60 }, [185, 185]],
  ['a bill below its plan that was the whole bill', { water: [40, VERIFIED] }, [158, 158]],
  ['one above, one below', { phone: 95, water: [40, VERIFIED] }, [165, 165]],
  ['one above, one nobody paid', { phone: 95, gym: null }, [144.5, 174.5]],
  ['the mortgage above its plan', { mortgage: 510 }, [167.5, 167.5], 510],
]) test('saved, and read back as it was open: ' + what, async () => {
  const x = world(paid), { bills } = view(x).stackSummary;
  assert.deepEqual([bills.paid, bills.other, bills.mortgage], [...figures, mortgage], 'the page before the save');
  for (const record of await save(x)) {
    const before = JSON.stringify(record), shown = view(x, [record]);
    assert.deepEqual([shown.capturedClose.kind, ...head(shown)], ['closing', ...figures, mortgage]);
    const money = amount => '$' + whole(amount).toLocaleString('en-CA');
    assert.deepEqual([line(shown, 'bills'), line(shown, 'mortgage')], ['\u2212 Bills ' + money(figures[1]), '\u2212 Mortgage ' + money(mortgage)]);
    assert.equal(JSON.stringify(record), before, 'the saved record is not touched');
  }
});

// Records that say something else than their rows, made from a saved one: the load is what was deducted, whatever the rows say.
test('a difference the rows do not explain stays a dash, and so do two explanations', async () => {
  const x = world({ phone: 95, mortgage: 507 }), [record] = await save(x);
  const load = record.content.publication.periodBillLoad, whole = [174.5, 174.5, 507], dash = [null, null, null];
  assert.equal(load, 681.5);
  for (const [cents, expected] of [[0, whole], [100, dash], [-100, dash], [-700, dash], [-1400, [167.5, 167.5, 500]]]) {
    const other = structuredClone(record);
    other.content.publication.periodBillLoad = (load * 100 + cents) / 100;
    // 7 less: the phone at its plan, or the mortgage at its plan. 14 less: both.
    assert.deepEqual(head(view(x, [other])), expected, cents / 100 + ' beside the rows');
  }
  const shown = view(x, [Object.assign(structuredClone(record), { content: { ...record.content, publication: { ...record.content.publication, periodBillLoad: load + 1 } } })]);
  assert.deepEqual([line(shown, 'bills'), line(shown, 'mortgage')], ['\u2212 Bills and debt payments $683', null]);
});
