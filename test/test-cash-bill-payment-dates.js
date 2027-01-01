'use strict';
/* #2724: one payment linked to a bill's Lunch Money item, of the bill's amount, pays the nearest due date, however early or late. It counts once, in
 * the bill's own period: 2,000 pay - 200 Budget - 120 bill = 1,680 on the running page, on the finished page and in both saves. The timer only saves
 * the period that ended last, so from 21 days late (paid January 14, seen January 15) the refresh alone saves December, as for every bill.
 * What comes after the save changes nothing (amendment 3.3). Invented household. `node test/test-cash-bill-payment-dates.js` */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { after, before, test } = require('node:test');
const H = require('./lib/refresh-household/house');
const createDriver = require('./lib/refresh-household/driver');
const { loadStackPage } = require('./lib/budget-page-harness');

const root = path.join(__dirname, '..');
const BANK = 'chequing-a';
const PAYEE = 'Invented Waste Collection';
const OPENING = '2026-11-20';
const PERIOD = { start: '2026-12-18', end: '2026-12-31' };
const DUE = '2026-12-24';
const RIGHT = 2000 - 200 - 120; // One payroll, one fully used Budget pot, one bill in its due period.
const revision = execFileSync('git', ['-c', 'safe.directory=' + root.replaceAll('\\', '/'), 'rev-parse', 'HEAD'],
  { cwd: root, encoding: 'utf8' }).trim();
const identity = { ...H.identity, rules: [
  H.identity.rules[0],
  { eventId: 'waste', atlasAccountId: BANK, direction: 'debit', payeePattern: PAYEE,
    lunchMoneyRecurringIds: ['7001'], requiredPostingEvidence: 'posted' },
] };
const driver = createDriver(root, { identity });
Object.assign(process.env, { RENDER: 'true', RENDER_GIT_COMMIT: revision,
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: root.replaceAll('\\', '/') });
driver.setMap({ ...H.accountMap, savingsLinks: undefined, mappings: H.accountMap.mappings
  .filter(row => ['chequing-a', 'chequing-b', 'savings'].includes(row.canonical.id))
  .map(row => ({ ...row, atlasRole: 'household-cash' })) });
after(() => driver.close());

const datePlus = (date, days) => H.dstr(H.day(date) + days);
const clock = (date, hour) => H.day(date) * H.D + hour * 3600000;
const payment = (id, date) => ({
  id, date, acct: BANK, cents: 12000, cat: 'Utilities', payee: PAYEE,
  from: clock(date, 8), raw: { recurring_id: 7001 }, nobal: date < OPENING,
});

function canonical(frequency, variant = {}) {
  const data = H.canonical();
  const { plan } = data;
  data.debts = [];
  data.meta.asOf = plan.opening.asOf = OPENING;
  plan.startingCash.breakdown.forEach(row => { row.evidenceDate = OPENING; });
  plan.startingCash.heldElsewhere = [];
  delete plan.savingsEarmarks;
  delete plan.savingsPoolObservation;
  delete plan.cardPurchaseCoverage;
  plan.income = [{ ...plan.income[0], anchor: OPENING, amount: 2000 }];
  plan.bills = [{ id: 'waste', label: PAYEE, day: variant.day ?? 24, month: 12, anchor: variant.due ?? DUE,
    frequency, amount: variant.amount ?? 120, confidence: 'confirmed', payingAccount: BANK }];
  plan.budget.categories = [{ ...plan.budget.categories[0], plannedPayday: 200 }];
  plan.commitments = [];
  plan.obligations = [];
  return data;
}

async function visible(data, start = PERIOD.start) {
  const page = await loadStackPage({ data, build: 'invented-release-build' });
  assert.equal(page.status(), 'rendered');
  page.selectPeriod(start);
  return page.context().recommendation.payPeriodViews.find(row => row.start === start)
    ?.stackSummary?.surplus?.amount ?? null;
}

function saved(session, start = PERIOD.start) {
  return session.rows.map(row => JSON.parse(row.record).content)
    .find(row => row.kind === 'closing' && row.period.start === start)
    ?.publication.closeStackSurplus?.amount ?? null;
}

async function play(frequency, offset, later, edit, january, variant = {}) {
  const paid = datePlus(variant.due ?? DUE, offset);
  const prior = { monthly: variant.prior ?? '2026-11-24', quarterly: variant.prior ?? '2026-09-24', yearly: '2025-12-24' };
  const rows = [
    ...[OPENING, '2026-12-04', PERIOD.start, '2027-01-01', '2027-01-15'].map((date, i) => ({
      id: 970000 + i, date, acct: BANK, cents: -200000, cat: 'Payroll', payee: 'Invented Employer', from: clock(date, 8),
    })),
    { id: 970010, date: '2026-12-19', acct: 'chequing-b', cents: 20000, cat: 'Groceries',
      payee: 'Invented Store', from: clock('2026-12-19', 8) },
    payment(970011, prior[frequency]),
    payment(970012, paid),
  ];
  if (edit) edit(rows);
  const refresh = driver.session();
  const timer = driver.session();
  const args = (date, hour = 19) => {
    const snapshot = H.snapshot(rows, clock(date, hour));
    if (variant.tag) snapshot.tags = [...snapshot.tags, { id: 803, name: 'bill verified' }];
    return [canonical(frequency, variant), H.iso(clock(date, hour)), snapshot];
  };
  const running = await refresh.refresh(...args(PERIOD.end), 'ok', false);
  await timer.refresh(...args(PERIOD.end), 'ok', false);
  refresh.restart();
  timer.restart();
  const finishedDay = paid > '2027-01-01' ? datePlus(paid, 1) : '2027-01-02';
  const finished = await refresh.refresh(...args(finishedDay));
  await timer.refresh(...args(finishedDay), 'ok', false);
  await timer.timed(...args(finishedDay, 21), PERIOD);
  if (variant.requireLinked) {
    const represented = finished.data.liveOverlay.currentPeriodActuals.transactions.filter(row => row.date === paid && row.representedBill && row.amount === variant.amount);
    assert.equal(represented.length, 1, 'exact native link represents the debit once');
    assert.deepEqual(finished.data.liveOverlay.representedEvents.filter(row => row.id === 'waste').map(row=>row.date), [variant.due]);
    // The late debit was already funded in December; the January 15 period has
    // one $2,000 payroll and no actual household spending, so it closes at $2,000.
    const paidPeriod = { start:'2027-01-15', end:'2027-01-28' };
    const late = await refresh.refresh(...args('2027-01-29'));
    await timer.refresh(...args('2027-01-29'), 'ok', false);
    await timer.timed(...args('2027-01-29',21), paidPeriod);
    assert.deepEqual([await visible(late.data,paidPeriod.start),saved(refresh,paidPeriod.start),saved(timer,paidPeriod.start)], [2000,2000,2000]);
  }
  if (variant.requireHeld) {
    assert.equal(finished.data.liveOverlay.currentPeriodActuals.transactions.filter(row => row.date === paid && row.representedBill && row.amount === variant.amount).length, 0, 'ambiguous native series does not invent an occurrence');
  }
  const first = [await visible(running.data), await visible(finished.data), saved(refresh), saved(timer)];
  if (january) {
    const next = { start: '2027-01-01', end: '2027-01-14' };
    // Seen on its last day, so that nothing can have gone unseen (scripts/period-open-rows.js).
    for (const session of [refresh, timer]) await session.refresh(...args(next.end), 'ok', false);
    const read = await refresh.refresh(...args('2027-01-16'));
    await timer.refresh(...args('2027-01-16'), 'ok', false);
    await timer.timed(...args('2027-01-16', 21), next);
    return [await visible(read.data, next.start), saved(refresh, next.start), saved(timer, next.start)];
  }
  if (!later) return first;
  const next = datePlus(finishedDay, 1);
  rows.push({ ...payment(970013, next), ...later });
  const after = await refresh.refresh(...args(next));
  await timer.refresh(...args(next), 'ok', false);
  await timer.timed(...args(next, 21), PERIOD);
  return [first, [await visible(after.data), saved(refresh), saved(timer)]];
}

// The first refresh of a process is refused (live-refresh-invalidated), whatever the household; the figures are read after it.
before(async () => { await driver.ready; await play('monthly', 1); });

for (const [frequency, offsets] of [['monthly', [-14, -8, 6, 14]], ['quarterly', [-25, -12, 12, 20, 21]], ['yearly', [-20, 12, 25]]]) {
  for (const offset of offsets) test(`a ${frequency} bill paid ${Math.abs(offset)} days ${offset < 0 ? 'early' : 'late'}`, async () => {
    assert.deepEqual(await play(frequency, offset), [RIGHT, RIGHT, RIGHT, offset > 20 ? null : RIGHT],
      'running page, finished page, refresh save and timer save');
  });
}

for (const [what, later] of [['a second linked payment', {}], ['a return', { cents: -12000 }]]) {
  test(what + ' after the save leaves the saved period as it is', async () => {
    assert.deepEqual(await play('quarterly', -12, later), [[RIGHT, RIGHT, RIGHT, RIGHT], [RIGHT, RIGHT, RIGHT]]);
  });
}

// Not the clear case: every figure stays as it was before this rule. One bill of 120 is still due and the linked 120 is spending: 2,000 - 200 - 120 - 120.
const LIVE = 2000 - 200 - 120 - 120;
for (const [what, edit, expected] of [
  ['the bill was already paid by name in two parts', rows => rows.push(
    { ...payment(970020, '2026-12-10'), cents: 6000, raw: {} }, { ...payment(970021, '2026-12-14'), cents: 6000, raw: {} }), [LIVE, LIVE, null, null]],
  ['the linked payment is one part of a split row', rows => { rows.find(row => row.id === 970012).raw.split_parent_id = 970030; }, [LIVE, LIVE, null, null]],
  ['the linked payment is still pending', rows => { rows.find(row => row.id === 970012).pending = true; }, [LIVE, LIVE, null, null]],
]) test('not the clear case: ' + what, async () => {
  assert.deepEqual(await play('quarterly', 6, undefined, edit), expected);
});

test('a linked payment above the bill, posted in the next period, keeps its excess there', async () => {
  // Paid 125 on January 2: December holds the 120, January takes the 5 beyond it: 2,000 - 5 = 1,995 on the page and in both saves.
  const all = await play('quarterly', 9, undefined, rows => { rows.find(row => row.id === 970012).cents = 12500; }, true);
  assert.deepEqual(all, [1995, 1995, 1995]);
});

test('a linked payment above the bill, posted before its period, belongs whole to the bill', async () => {
  // Paid 125 on December 12 for December 24: 2,000 - 200 - 125 = 1,675.
  assert.deepEqual(await play('quarterly', -12, undefined, rows => { rows.find(row => row.id === 970012).cents = 12500; }), [1675, 1675, 1675, 1675]);
});


// #2724 original: due Dec 18, paid Dec 30 with its exact native link from the other mapped chequing.
// $2,000 - $200 - $60 = $1,740. The prior exact linked occurrence Sep 18 is outside the
// compact replay window. Both writers must preserve its answer across restart, without saving the prior row.
const ORIGINAL = { day: 18, due: '2026-12-18', prior: '2026-09-18', amount: 60, tag: true };
function crossAccountRows(rows) {
  rows.find(row => row.id === 970011).cents = 6000;
  Object.assign(rows.find(row => row.id === 970012), { cents: 6000, acct: 'chequing-b' });
}
for (const [name, alter, expected] of [
  ['original exact native link and prior occurrence', () => {}, [1740,1740,1740,1740]],
  ['missing prior identity', rows => { delete rows.find(row => row.id === 970011).raw.recurring_id; }, [1680,1680,null,null]],
  ['different prior identity', rows => { rows.find(row => row.id === 970011).raw.recurring_id = 7002; }, [1680,1680,null,null]],
  ['different prior amount', rows => { rows.find(row => row.id === 970011).cents = 5000; }, [1680,1680,null,null]],
  ['different current identity', rows => { rows.find(row => row.id === 970012).raw.recurring_id = 7002; }, [1680,1680,1680,1680]],
  ['no native link', rows => { delete rows.find(row => row.id === 970012).raw.recurring_id; }, [1680,1680,1680,1680]],
  ['note alone', rows => { const row = rows.find(row => row.id === 970012); delete row.raw.recurring_id; row.notes = 'bill paid: ' + PAYEE; }, [1680,1680,1680,1680]],
  ['tag alone', rows => { const row = rows.find(row => row.id === 970012); delete row.raw.recurring_id; row.tag = 803; }, [1680,1680,null,null]],
]) test('cross-account: ' + name, async () => {
  assert.deepEqual(await play('quarterly',12,undefined,rows => { crossAccountRows(rows); alter(rows); },false,ORIGINAL), expected);
});

// #2724: the explicit native series link and a prior paid occurrence identify a single
// unpaid quarterly occurrence, even when the payment falls in a later payday.
test('cross-account native link more than 25 days late', async () => {
  assert.deepEqual(await play('quarterly', 40, undefined, crossAccountRows, false, {...ORIGINAL, requireLinked:true}), [1740,1740,1740,null]);
});

// Same exact old recurring item, but two plausible unpaid occurrences in the retained window.
test('cross-account native link with two possible due occurrences stays unrepresented', async () => {
  await play('monthly', 40, undefined, crossAccountRows, false, {...ORIGINAL, prior:'2026-11-18', requireHeld:true});
});

test('cross-account native linked payment on the due date', async () => {
  assert.deepEqual(await play('quarterly',0,undefined,crossAccountRows,false,ORIGINAL), [1740,1740,1740,1740]);
});
test('cross-account monthly native linked payment after its due date', async () => {
  assert.deepEqual(await play('monthly',12,undefined,crossAccountRows,false,{...ORIGINAL, prior:'2026-11-18'}), [1740,1740,1740,1740]);
});
