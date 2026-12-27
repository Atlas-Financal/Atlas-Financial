'use strict';
// A savings goal's purchase on a card that Bills pays off (#2603, #2589, #2708). Everything invented.
// Pay 1,000 on Oct 9 and 500 on Oct 13, Budget 200, one card. Savings 500: a trip of 300 is due first, then gifts of 400.
// By hand: Remaining (gifts) = Savings in the bank - 300 - what is still unpaid of the gifts on the card.
// Surplus = 1,500 - 200 while the period runs, 1,500 - the groceries once it ends, less what Bills paid beyond what the card needed.

const assert = require('node:assert/strict');
const { CARDS: C, CARDNAME } = require('./lib/refresh-household/house');
const { observation, pay, buy } = require('./test-one-doubtful-card-payment');
const { nativeRefundGroup } = require('./ledger-simulator/savings-refund-posting');
const { loadStackPage } = require('./lib/budget-page-harness');
const { walk } = require('./lib/served-visibility');
const { pgWorld, withClaims } = require('./fixtures/period-history-pg-double');
const Live = require('../scripts/live-plan');
const Refresh = require('../scripts/period-history-refresh-capture');
const Auto = require('../scripts/period-history-auto-capture');
const Pg = require('../scripts/private-period-history-postgres');
const History = require('../scripts/period-history-read');

const START = '2026-10-09', END = '2026-10-22', NOTE = 'card payment: ' + CARDNAME[C[0]];
const GOALS = [['trip', 7001, 300, '2026-11-20'], ['gifts', 7002, 400, '2026-12-10']];
const gift = (day, amount) => [{ day, account: C[0], amount, category: 'Gifts', payee: 'Invented toy shop', tagIds: [7002] }];
const savings = (day, amount) => pay(day, amount, 'savings', NOTE), bills = (day, amount) => pay(day, amount, 'chequing-a', NOTE);

// pooled: the Savings pool names the gifts goal too. The trip is always named.
const worldOf = pooled => w => {
  w.accounts.find(a => a.id === 'savings').value -= 500;
  w.commitments = GOALS.map(([id, , amount, date]) => ({ id, label: 'Invented ' + id, date, amount, confidence: 'confirmed', sinkingFund: true }));
  w.tags = GOALS.map(([id, tag]) => ({ id: tag, name: 'Invented ' + id }));
  w.links = GOALS.map(([id, tag, , date]) => ({ tagId: tag, goalRef: { kind: 'commitment', id }, occurrenceDate: date,
    effectiveFrom: '2026-09-01', effectiveThrough: '2026-12-31' }));
  if (!pooled) {
    const patch = w.planPatch;
    w.planPatch = plan => { patch(plan); for (const pool of plan.savingsEarmarks.pools) pool.goalRefs = pool.goalRefs.filter(ref => ref.id !== 'gifts'); };
  }
  // The ledger ties a return to its purchase in one group.
  const tagged = w.transactions.filter(r => r.tag_ids?.includes(7002)), back = tagged.find(r => Number(r.amount) < 0);
  if (back) w.transactions.push(nativeRefundGroup([tagged.find(r => Number(r.amount) > 0), back]));
};

const cents = text => {
  const m = /([−-]?)\$([\d,]+)(?:\.(\d{1,2}))?/.exec(text || '');
  return m ? (m[1] ? -1 : 1) * (Number(m[2].replaceAll(',', '')) + Number((m[3] || '').padEnd(2, '0')) / 100) : null;
};
async function show(input, records = []) {
  const { data } = Live.fromObservation(input);
  data.periodHistory = records;
  const page = await loadStackPage({ data });
  const sheet = page.sandbox.StackSheet.html(page.context(), 'savings:commitment:gifts') || '';
  const left = cents(walk((/<dt[^>]*>Remaining<\/dt><dd[^>]*>([\s\S]*?)<\/dd>/.exec(sheet) || [])[1] || '').text);
  page.selectPeriod(START);
  return { left, surplus: cents(walk(page.blockHtml('waterfall')).text.split('Surplus after deductions')[1]) };
}
function archive() {
  const world = pgWorld();
  withClaims(world.catalog);
  const client = new world.Client({});
  client.seen = 4;
  const store = Pg.createPeriodHistoryPostgresStore({ client, claims: true });
  return { ...store, async records() { return History.recordsFrom(store, await store.read({ withRecords: true })); },
    onLoss: () => () => {}, retire: async () => {} };
}

// [name, pooled, rows after 120 of groceries (or `groceries`), minimum due,
//  Remaining while running, Surplus while running, Surplus finished and saved]
const CASES = [
  // #2603: part of the gift came back.
  ['a returned part, the rest repaid by Savings', true, [gift(12, 80), gift(14, -30), savings(15, 50)], 0, 150, 1300, 1380],
  ['and Bills pays beyond', true, [gift(12, 80), gift(14, -30), savings(15, 50), bills(16, 170)], 0, 150, 1250, 1330],
  ['two gifts, one payment for both', true, [gift(12, 80), gift(13, 45), gift(14, -30), savings(15, 95), bills(16, 150)], 0, 105, 1270, 1350],
  ['Savings paid before the return', true, [gift(12, 80), savings(13, 80), gift(14, -30), bills(16, 150)], 0, 120, 1270, 1350],
  ['a full price still wins', true, [gift(12, 80), gift(13, 50), gift(14, -30), savings(15, 50), bills(16, 200)], 0, 150, 1270, 1350],
  ['a return on a card with a minimum', true, [gift(12, 80), gift(14, -30), bills(16, 120)], 30, null, 1300, 1380],
  // #2708: Bills pays the card off, groceries and gift.
  ['groceries and a gift paid off', true, [gift(12, 50), bills(16, 170)], 30, null, 1300, 1380],
  ['paid off in two parts', true, [gift(12, 50), bills(16, 120), bills(17, 50)], 30, null, 1300, 1380],
  ['more than the card needed', true, [gift(12, 50), bills(16, 200)], 30, null, 1270, 1350],
  // #2589: no Savings pool names the gifts.
  ['unnamed goal: a returned part, card not repaid', false, [gift(12, 80), gift(14, -30)], 0, 150, 1300, 1380],
  ['unnamed goal: bought again after Savings paid', false, [gift(12, 80), savings(15, 80), gift(17, 25)], 0, 95, 1300, 1380],
  ['unnamed goal: Savings paid, then Bills pays beyond', false, [gift(12, 80), savings(15, 80), bills(16, 200)], 0, 120, 1220, 1300],
];

(async () => {
  for (const [name, pooled, rows, minimum, left, running, closed] of CASES) {
    const at = day => observation(day, [buy(10, 120), ...rows], { minimum, edit: worldOf(pooled) });
    const now = () => new Date(at(23).payload.fetchedAt);
    const open = await show(at(20));
    const refresh = archive(), timer = archive(), input = at(23);
    await Refresh.captureOnce({ input, store: refresh, now });
    await Auto.runOnce({ canonical: input.data, env: {}, period: { start: START, end: END },
      windowStart: input.payload.fetchedAt, openStore: async () => timer,
      observe: async () => ({ qualified: true, evidence: { payload: input.payload } }), buildInput: () => input, now });
    const kept = [];
    for (const store of [refresh, timer]) {
      const records = await store.records();
      const record = records.find(row => row.content.kind === 'closing' && row.content.period.start === START);
      assert.ok(record, `${name}: saved`);
      kept.push(record.content.publication.closeStackSurplus.amount);
    }
    const next = await show(at(26), await refresh.records());
    assert.deepEqual([open.surplus, next.surplus, ...kept], [running, closed, closed, closed],
      `${name}: Surplus running, finished, saved by refresh, saved by timer`);
    if (left != null) assert.deepEqual([open.left, next.left], [left, left], `${name}: Remaining running and in the next period`);
  }
  console.log(`goal purchase on a paid card: ${CASES.length} cases`);
})().catch(error => { console.error(error); process.exitCode = 1; });
