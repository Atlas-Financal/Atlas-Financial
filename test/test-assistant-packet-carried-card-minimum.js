'use strict';
/* Proof: the assistant packet's current-period bills list includes a carried
 * card minimum once and stays in step with the Stack page (#2254, #1734 caveat).
 *
 * Invented world (test/fixtures/card-coverage-aggregate-world.js):
 *   Pay periods 2026-09-18..2026-10-01 and 2026-10-02..2026-10-15, observed as
 *   of 2026-10-05; one $25 invented card minimum due 2026-09-25.
 *   Every expected dollar figure is computed by hand from those invented rows:
 *     1. Partial prior payment ($20 on 09-26): 25 - 20 = 5.00 carried;
 *        planned 5, actual 0, remaining 5, upcoming, estimated.
 *     2. Further partial payment this period (+$2 on 10-03): 5 - 2 = 3.00 left;
 *        planned 5, actual 2, remaining 3, upcoming, estimated.
 *     3. Full settlement this period (+$5 on 10-03): 5 - 5 = 0.00 left;
 *        planned 5, actual 5, remaining 0, represented, estimated.
 *     4. Alongside an ordinary $40 bill due 10-10: packet bills carries both
 *        (billsTotal 2, carried minimum once) while stackBills keeps only the
 *        non-card-minimum bill ($40).
 *     5. Negative controls (no spurious carry in packet bills): paid in full
 *        ($25), unnamed transfer ($20 without card-payment note), and a
 *        confirmed statement this period ($30 due 10-10).
 *        What nothing paid stays owed (OD-055; #2440, lead's ruling of
 *        2026-12-19: a quiet payday does not forgive a confirmed minimum):
 *        not paid at all, 25 - 0 = 25.00 carried whole; two periods later
 *        (2026-10-20), 25 - 20 = 5.00, still one row and no larger.
 *     6. Mutants:
 *        - Pre-#2009 Forecast bug (carriedCardRemainderEvents removed from
 *          public/forecast.js:currentPeriodBills): page keeps the carry while
 *          the packet omits it, and the proof assertion rejects the mutant.
 *        - Carry ignoring current-period payment (public/forecast-bills.js):
 *          packet leaves remaining at 5 instead of 3 after a $2 payment, and
 *          the proof assertion rejects the mutant.
 *        - Packet filtering out carried rows (scripts/assistant-packet.js):
 *          packet omits the carried row while Forecast publishes it, and the
 *          proof assertion rejects the mutant.
 *        - Duplicate carried row in currentPeriodAction.bills: the proof
 *          assertion rejects double-counting.
 *
 * `node test/test-assistant-packet-carried-card-minimum.js`
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const F = require('../public/forecast');
const Assistant = require('../scripts/assistant-packet');
const { readForecastSource } = require('./lib/engine-source');
const { FORECAST_BILLS_SCRIPT } = require('./lib/engine-scripts');
const { loadStackPage } = require('./lib/budget-page-harness');
const { world: plainWorld, run } = require('./fixtures/card-coverage-aggregate-world');
// Only a shortfall against a statement minimum carries (Dale, #821 7551918654; #2379), so the carried minimum below is the
// card's recorded statement minimum (25, due and scheduled 2026-09-25). A shortfall against a planned amount is check 5.
const statementMinimum = x => { x.data.plan.obligations[0].statementOccurrences = [{ scheduledDate: '2026-09-25',
  dueDate: '2026-09-25', minimum: 25, currency: 'cad', confidence: 'confirmed' }]; };
const world = (rows, opts = {}) => plainWorld(rows, { ...opts, edit: x => { statementMinimum(x); if (opts.edit) opts.edit(x); } });

const OPTS = { asOf: '2026-10-05', minimumDate: '2026-09-25' };
const CARD_ID = world([], OPTS).cardId;
const CARD_NOTE = 'card payment: ' + CARD_ID.replace(/visa$/i, ' visa');
const CARRIED_ID = 'travel#carried@2026-09-25';
const PERIOD_START = '2026-10-02';
const PERIOD_END = '2026-10-15';

const pay = (amount, date, notes = CARD_NOTE) => [
  ['bills', amount, date, 'cash', { notes }],
  ['card', -amount, date, 'credit'],
];
const payUnnamed = (amount, date) => [
  ['bills', amount, date, 'cash'],
  ['card', -amount, date, 'credit'],
];

const FORECAST_FILE = path.join(__dirname, '..', 'public', 'forecast.js');
const BILLS_FILE = path.join(path.dirname(FORECAST_FILE), FORECAST_BILLS_SCRIPT);
const PACKET_FILE = path.join(__dirname, '..', 'scripts', 'assistant-packet.js');

function compileForecastMutant(from, to, tag, file = FORECAST_FILE) {
  const source = readForecastSource(file);
  assert.equal(source.split(from).length, 2, 'mutant anchor must appear exactly once: ' + tag);
  const mod = new Module(FORECAST_FILE, module);
  mod.filename = FORECAST_FILE;
  mod.paths = Module._nodeModulePaths(path.dirname(FORECAST_FILE));
  if (file === FORECAST_FILE) {
    mod._compile(source.replace(from, to), file.replace(/\.js$/, '-' + tag + '.js'));
  } else {
    const dep = new Module(file, mod);
    dep.filename = file;
    dep.paths = mod.paths;
    dep._compile(source.replace(from, to), file);
    const localImport = './' + path.basename(file, '.js');
    const shippedRequire = mod.require.bind(mod);
    mod.require = name => (name === localImport ? dep.exports : shippedRequire(name));
    mod._compile(readForecastSource(FORECAST_FILE), FORECAST_FILE);
  }
  return mod.exports;
}

function compilePacketMutant(from, to, tag) {
  const source = fs.readFileSync(PACKET_FILE, 'utf8');
  assert.equal(source.split(from).length, 2, 'packet mutant anchor must appear exactly once: ' + tag);
  const mod = new Module(PACKET_FILE, module);
  mod.filename = PACKET_FILE;
  mod.paths = Module._nodeModulePaths(path.dirname(PACKET_FILE));
  mod._compile(source.replace(from, to), PACKET_FILE.replace(/\.js$/, '-' + tag + '.js'));
  return mod.exports;
}

function withEngine(engine, fn) {
  const real = { ...F };
  Object.assign(F, engine);
  try {
    return fn();
  } finally {
    Object.assign(F, real);
  }
}

function buildPacketFor(data, packetModule = Assistant) {
  return packetModule.buildPacket({
    data: structuredClone(data),
    periods: null,
    questionsMarkdown: '',
    env: {},
  });
}

async function observeAndLoad(rows, opts = OPTS) {
  const state = run(world(rows, opts));
  const data = state.observed.data;
  const page = await loadStackPage({ data: structuredClone(data) });
  assert.equal(page.status(), 'rendered', 'the Stack page renders the invented world');
  const view = page.context().recommendation.payPeriodViews.find(p => p && p.timelineRole === 'current');
  assert.ok(view, 'the Stack page exposes a current pay-period view');
  const packet = buildPacketFor(data);
  assert.equal(Assistant.looksSanitized(packet), true, 'the packet stays sanitized');
  return { state, data, page, view, packet };
}

function assertCarriedPacketCase(packet, view, expected) {
  assert.equal(packet.forecast.status, 'ok');
  const action = packet.forecast.currentPeriodAction;
  assert.equal(action.status, 'ok');
  assert.equal(action.periodStart, PERIOD_START);
  assert.equal(action.periodEnd, PERIOD_END);
  assert.equal(action.billsTotal, expected.billsTotal);
  assert.equal(action.billsTruncated, false);
  assert.equal(action.bills.length, expected.billsTotal);

  const carried = action.bills.filter(row => row.id.includes('#carried@'));
  assert.equal(carried.length, 1, 'packet bills lists the carried card minimum exactly once');
  const row = carried[0];
  assert.equal(row.id, CARRIED_ID);
  assert.equal(row.date, OPTS.asOf);
  assert.match(row.label, /carried from 2026-09-25/);
  assert.equal(row.planned, expected.planned);
  assert.equal(row.actual, expected.actual);
  assert.equal(row.remaining, expected.remaining);
  assert.equal(row.settlement, expected.settlement);
  assert.equal(row.confidence, 'estimated');

  // Parity with the Stack page's active pay-period view.
  const viewCarried = (view.bills || []).filter(b => b.carriedRemainder);
  assert.equal(viewCarried.length, 1, 'the page current period carries the same minimum once');
  assert.equal(viewCarried[0].id, row.id);
  assert.equal(viewCarried[0].date, row.date);
  assert.equal(viewCarried[0].planned, row.planned);
  assert.equal(viewCarried[0].actual, row.actual);
  assert.equal(viewCarried[0].remaining, row.remaining);
  assert.equal(viewCarried[0].confidence, row.confidence);
  assert.equal(viewCarried[0].stackBillPart, 'cardMinimum');
  assert.equal(viewCarried[0].stackBillDebtId, CARD_ID);

  // Stack's Bills card excludes card minimums; only ordinary bills appear in stackBills.
  assert.deepEqual(
    action.stackBills.map(b => b.id),
    expected.stackBillIds,
    'stackBills contains only non-card-minimum bills',
  );
}

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
  console.log('  PASS  ' + name);
}

async function main() {
  console.log('=== assistant packet: carried card minimum in current-period bills ===');

  const partial = await observeAndLoad(pay(20, '2026-09-26'));
  await check('1. partial prior payment (20 of 25): packet lists the 5.00 carry once and matches the page', async () => {
    assertCarriedPacketCase(partial.packet, partial.view, {
      billsTotal: 1,
      planned: 5,
      actual: 0,
      remaining: 5,
      settlement: 'upcoming',
      stackBillIds: [],
    });
  });

  const furtherPartial = await observeAndLoad([...pay(20, '2026-09-26'), ...pay(2, '2026-10-03')]);
  await check('2. further partial payment this period (+2.00): packet keeps 5.00 planned, 2.00 actual, 3.00 remaining', async () => {
    assertCarriedPacketCase(furtherPartial.packet, furtherPartial.view, {
      billsTotal: 1,
      planned: 5,
      actual: 2,
      remaining: 3,
      settlement: 'upcoming',
      stackBillIds: [],
    });
  });

  const settled = await observeAndLoad([...pay(20, '2026-09-26'), ...pay(5, '2026-10-03')]);
  await check('3. settled this period (+5.00): packet keeps 5.00 planned, 5.00 actual, 0.00 remaining, represented', async () => {
    assertCarriedPacketCase(settled.packet, settled.view, {
      billsTotal: 1,
      planned: 5,
      actual: 5,
      remaining: 0,
      settlement: 'represented',
      stackBillIds: [],
    });
  });

  await check('4. alongside an ordinary $40 bill: bills lists both while stackBills lists only the ordinary bill', async () => {
    const withBill = await observeAndLoad(pay(20, '2026-09-26'), {
      ...OPTS,
      edit: x => {
        x.data.plan.bills = [{
          id: 'invented-water',
          label: 'Invented water',
          amount: 40,
          frequency: 'monthly',
          day: 10,
          confidence: 'confirmed',
          payingAccount: 'chequing-a',
        }];
      },
    });
    assertCarriedPacketCase(withBill.packet, withBill.view, {
      billsTotal: 2,
      planned: 5,
      actual: 0,
      remaining: 5,
      settlement: 'upcoming',
      stackBillIds: ['invented-water'],
    });
    const ordinary = withBill.packet.forecast.currentPeriodAction.bills.find(b => b.id === 'invented-water');
    assert.ok(ordinary, 'the ordinary bill stays in packet bills beside the carry');
    assert.equal(ordinary.planned, 40);
    assert.equal(ordinary.remaining, 40);
    assert.equal(withBill.packet.forecast.currentPeriodAction.stackBills[0].amount, 40);
  });

  await check('5. no spurious carried row when paid, unnamed or superseded by a statement; one row for what is still owed', async () => {
    const paidInFull = await observeAndLoad(pay(25, '2026-09-26'));
    assert.equal(paidInFull.packet.forecast.currentPeriodAction.billsTotal, 0);
    assert.deepEqual(paidInFull.packet.forecast.currentPeriodAction.bills, []);

    // Corrected (OD-055, #2440): this expected no row, which dropped 25.00 that is confirmed and still owed.
    const unpaid = await observeAndLoad([]);
    assertCarriedPacketCase(unpaid.packet, unpaid.view, {
      billsTotal: 1,
      planned: 25,
      actual: 0,
      remaining: 25,
      settlement: 'upcoming',
      stackBillIds: [],
    });

    const unnamed = await observeAndLoad(payUnnamed(20, '2026-09-26'));
    assert.equal(unnamed.packet.forecast.currentPeriodAction.billsTotal, 0);
    assert.deepEqual(unnamed.packet.forecast.currentPeriodAction.bills, []);

    // A shortfall against a planned (not statement) minimum carries nothing (#2379).
    const planned = await observeAndLoad(pay(20, '2026-09-26'), { ...OPTS, edit: x => { x.data.plan.obligations[0].statementOccurrences = undefined; } });
    assert.equal(planned.packet.forecast.currentPeriodAction.bills.filter(b => b.id.includes('#carried@')).length, 0);

    const twoPeriodsLater = await observeAndLoad(pay(20, '2026-09-26'), { ...OPTS, asOf: '2026-10-20' });
    // Corrected (the same rule): this expected nothing. Nothing paid the 5.00 in between, so it is owed once, not twice.
    assert.deepEqual(
      twoPeriodsLater.packet.forecast.currentPeriodAction.bills.filter(b => b.id.includes('#carried@'))
        .map(b => [b.id, b.planned, b.actual, b.remaining, b.settlement, b.confidence]),
      [[CARRIED_ID, 5, 0, 5, 'upcoming', 'estimated']],
      'two pay periods later, the unpaid 5.00 is one row, from its original date and no larger',
    );

    const withStatement = await observeAndLoad(pay(20, '2026-09-26'), {
      ...OPTS,
      edit: x => {
        const base = x.data.plan.obligations[0];
        x.data.plan.obligations.push({
          ...base,
          id: 'travel-oct',
          date: '2026-10-10',
          statementOccurrences: [{
            scheduledDate: '2026-10-10',
            dueDate: '2026-10-10',
            minimum: 30,
            currency: 'cad',
            confidence: 'confirmed',
          }],
        });
      },
    });
    const stmtBills = withStatement.packet.forecast.currentPeriodAction.bills;
    assert.equal(stmtBills.filter(b => b.id.includes('#carried@')).length, 0, 'no carry beside a confirmed statement');
    assert.deepEqual(stmtBills.map(b => [b.id, b.planned, b.remaining]), [['travel-oct', 30, 30]]);
  });

  await check('6. mutants: catches the pre-#2009 omission, ignored current-period payment, packet drop, and duplicate carry', async () => {
    // Mutant A: the exact #1734 omission before PR #2009.
    const noCarryInAction = compileForecastMutant(
      'events.push(...carriedCardRemainderEvents(plan, asOf, coverageKnown, origin, periodLast));',
      '',
      'no-carry-in-action',
      FORECAST_FILE,
    );
    const mPartial = withEngine(noCarryInAction, () => buildPacketFor(partial.data));
    assert.equal(mPartial.forecast.currentPeriodAction.bills.filter(b => b.id.includes('#carried@')).length, 0);
    assert.throws(
      () => assertCarriedPacketCase(mPartial, partial.view, {
        billsTotal: 1, planned: 5, actual: 0, remaining: 5, settlement: 'upcoming', stackBillIds: [],
      }),
      assert.AssertionError,
      'pre-#2009 omission fails the packet proof',
    );

    const mFurther = withEngine(noCarryInAction, () => buildPacketFor(furtherPartial.data));
    assert.equal(mFurther.forecast.currentPeriodAction.bills.filter(b => b.id.includes('#carried@')).length, 0);
    assert.throws(
      () => assertCarriedPacketCase(mFurther, furtherPartial.view, {
        billsTotal: 1, planned: 5, actual: 2, remaining: 3, settlement: 'upcoming', stackBillIds: [],
      }),
      assert.AssertionError,
      'pre-#2009 omission on further partial payment fails the packet proof',
    );

    // Mutant B: current-period payment ignored on the carried minimum.
    const ignoreCurrentPay = compileForecastMutant(
      'const carried = event.carriedRemainder;',
      'const carried = null;',
      'ignore-current-pay',
      BILLS_FILE,
    );
    const mIgnoredPay = withEngine(ignoreCurrentPay, () => buildPacketFor(furtherPartial.data));
    assert.equal(mIgnoredPay.forecast.currentPeriodAction.bills[0].remaining, 5);
    assert.throws(
      () => assertCarriedPacketCase(mIgnoredPay, furtherPartial.view, {
        billsTotal: 1, planned: 5, actual: 2, remaining: 3, settlement: 'upcoming', stackBillIds: [],
      }),
      assert.AssertionError,
      'stale remaining (5 instead of 3) fails the packet proof',
    );

    // Mutant C: assistant-packet drops carried rows during selection.
    const packetDropper = compilePacketMutant(
      'return item.date >= start || listed.has(billOccurrenceKey(item));',
      "return !String(item.id || '').includes('#carried@') && (item.date >= start || listed.has(billOccurrenceKey(item)));",
      'drop-carried',
    );
    const mDropped = buildPacketFor(partial.data, packetDropper);
    assert.equal(mDropped.forecast.currentPeriodAction.bills.length, 0);
    assert.throws(
      () => assertCarriedPacketCase(mDropped, partial.view, {
        billsTotal: 1, planned: 5, actual: 0, remaining: 5, settlement: 'upcoming', stackBillIds: [],
      }),
      assert.AssertionError,
      'packet-side drop of carried row fails the proof',
    );

    // Mutant D: duplicate carried row in currentPeriodAction.bills.
    const dupPacket = structuredClone(partial.packet);
    dupPacket.forecast.currentPeriodAction.bills.push(structuredClone(dupPacket.forecast.currentPeriodAction.bills[0]));
    dupPacket.forecast.currentPeriodAction.billsTotal = dupPacket.forecast.currentPeriodAction.bills.length;
    assert.throws(
      () => assertCarriedPacketCase(dupPacket, partial.view, {
        billsTotal: 2, planned: 5, actual: 0, remaining: 5, settlement: 'upcoming', stackBillIds: [],
      }),
      /exactly once/,
      'duplicate carried row fails the once-only check',
    );
  });

  console.log(`\nPASS assistant packet carried card minimum (${passed}/${passed})`);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
