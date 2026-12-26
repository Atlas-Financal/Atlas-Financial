'use strict';
// Issue 2643 cure verification: when the served picture has no Surplus, lostPurchases compares the incoming reading
// against the last KNOWN Surplus and spending of the SAME period and SAME plan, provided no newer purchase came in
// since that known figure. Every higher-Surplus case, two real equal purchases, cold unknown, restart loss, prior
// period, changed plan, and stale known figure stay refused for 24 hours. Invented figures only.
const assert = require('node:assert/strict');
const {
  A, B, id, at, world, tx, observe, worker, controller, advise, active, Memory,
} = require('./lib/test-admission-b-world');

const T0 = '2026-10-14T17:00:00.000Z';
const FIRST = '2026-10-14T18:00:00.000Z';
const NEXT = '2026-10-15T18:00:00.000Z';
const BEFORE_RELEASE = '2026-10-16T17:59:00.000Z';
const RELEASE = '2026-10-16T18:00:00.000Z';
const P2_FIRST = '2026-10-24T18:00:00.000Z';
const P2_NEXT = '2026-10-25T18:00:00.000Z';
const P2_BEFORE = '2026-10-26T17:59:00.000Z';
const P2_RELEASE = '2026-10-26T18:00:00.000Z';
const TAKEN = 'eligible-for-display';
const REFUSED = 'rejected-before-display';
const CONFLICT = 'conflicting-live-cash-evidence';

async function read({
  time, plan = 400, baseline = 500, withPending = true, withPosted = true, postedPair = false,
  added = 0, txDate = '2026-10-11', addDate = '2026-10-15', bank = 2000, billsHold = false,
  priorPeriodRows = false, idOffset = 0, income = 2000, canonicalPlan,
}) {
  const date = time.slice(0, 10);
  const w = world({ date, plan, bank: billsHold ? 10 : bank });
  w.income[0].amount = income;
  for (const row of w.transactions) row.amount = (-income).toFixed(2);
  if (billsHold) {
    const prev = '2026-10-13';
    w.accounts[0].balanceDate = prev;
    w.accounts[0].raw = { plaid_last_successful_update: prev + 'T12:00:00.000Z', status: 'active' };
    w.planPatch = p => {
      p.cardPurchaseCoverage = { rule: 'aggregate-per-card-per-pay-period',
        opening: { confirmed: true, asOf: '2026-10-09', currency: 'cad', fundingAccountId: 'chequing-a', purchases: [] }, payDownOnly: [] };
      p.bills = [{ id: 'invented-bill', label: 'Invented utility', amount: null, frequency: 'monthly', day: 15, accountId: 'chequing-a' }];
    };
  }
  if (priorPeriodRows) {
    tx(w, B, 500, { payee: 'Invented bulk shop', date: '2026-10-11' }, { id: 95500 });
    tx(w, A, 60, { payee: 'Invented corner shop', date: '2026-10-11', pending: true }, { id: 95501 });
    tx(w, A, 60, { payee: 'Invented corner shop', date: '2026-10-11' }, { id: 95502 });
  }
  tx(w, B, baseline, { payee: 'Invented bulk shop', date: txDate }, { id: 95500 + idOffset });
  const shop = { payee: 'Invented corner shop', date: txDate };
  if (withPending) tx(w, A, 60, { ...shop, pending: !postedPair }, { id: 95501 + idOffset });
  if (withPosted) tx(w, A, 60, shop, { id: 95502 + idOffset });
  if (added) tx(w, A, added, { payee: 'Invented new shop', date: addDate }, { id: 95503 + idOffset });
  const fixture = observe(w, (payload, canonical) => {
    payload.fetchedAt = time;
    if (canonicalPlan) canonical.plan = structuredClone(canonicalPlan);
  });
  const result = await worker(fixture);
  assert.equal(result.check.qualified, true);
  assert.equal(Memory.completeTransactionCohort(result.data), true);
  return { fixture, result, time };
}

function figures(data) {
  const adv = advise(data);
  const view = active(adv);
  const actual = view.budgetProgress.household.actual;
  return {
    surplus: view.stackSummary.surplus.amount ?? null,
    spent: actual.completeness === 'complete' ? actual.amount : null,
    surplusReason: view.stackSummary.surplus.reason ?? null,
    issues: adv.cardPurchaseCoverage?.issues?.map(i => i.code) ?? [],
  };
}

async function show(c, r) {
  at(r.time);
  const page = await c.page(r.result, r.fixture.canonical);
  return {
    admission: page.admission,
    reason: page.data.liveOverlay?.retainedRefresh?.attempt?.reason ?? null,
    ...figures(page.data),
  };
}

function restart(c, fixture) {
  const saved = c.mem.exportClear();
  const restored = controller(fixture);
  assert(restored.mem.restoreClear(saved));
  assert(restored.mem.confirmRestored(id));
  return restored;
}

const variants = [
  { name: 'a', hand: '1380->1350', r1: { time: FIRST }, r2: { time: NEXT, withPending: false, added: 90 }, expect: TAKEN, nextSurplus: 1350 },
  { name: 'b', hand: '1380->1440', r1: { time: FIRST }, r2: { time: NEXT, withPending: false, added: 0 }, expect: REFUSED, nextSurplus: 1440 },
  { name: 'c', hand: '1380->1410', r1: { time: FIRST }, r2: { time: NEXT, withPending: false, added: 30 }, expect: REFUSED, nextSurplus: 1410 },
  { name: 'd', hand: '1440->1500', r1: { time: FIRST, withPosted: false, postedPair: true }, r2: { time: NEXT, withPending: false, withPosted: false, added: 0 }, expect: REFUSED, nextSurplus: 1500 },
  { name: 'e', hand: 'known 1380, served absent -> 1350', r0: { time: T0 }, r1: { time: FIRST, plan: null }, r2: { time: NEXT, withPending: false, added: 90 }, expect: TAKEN, nextSurplus: 1350 },
  { name: 'e0', hand: 'cold absent -> 1350', r1: { time: FIRST, plan: null }, r2: { time: NEXT, withPending: false, added: 90 }, expect: REFUSED, nextSurplus: 1350 },
  { name: 'f', hand: '1380->1350 (restart)', r1: { time: FIRST }, restart: true, r2: { time: NEXT, withPending: false, added: 90 }, expect: TAKEN, nextSurplus: 1350 },
  { name: 'g', hand: '1600->1600 (320->350)', r1: { time: FIRST, baseline: 200 }, r2: { time: NEXT, baseline: 200, withPending: false, added: 90 }, expect: TAKEN, nextSurplus: 1600 },
  { name: 'g-e', hand: 'known 1600/320, served absent -> 1600/350', r0: { time: T0, baseline: 200 }, r1: { time: FIRST, baseline: 200, plan: null }, r2: { time: NEXT, baseline: 200, withPending: false, added: 90 }, expect: TAKEN, nextSurplus: 1600 },
  { name: 'h', hand: '1380->1440 (2 real 60s)', r1: { time: FIRST, postedPair: true }, r2: { time: NEXT, withPending: false, added: 0 }, expect: REFUSED, nextSurplus: 1440 },
  { name: 'i', hand: 'known 1380, bills-hold absent -> 1350', r0: { time: T0 }, r1: { time: FIRST, billsHold: true }, r2: { time: NEXT, withPending: false, added: 90 }, expect: TAKEN, nextSurplus: 1350, checkBillsHold: true },
  { name: 'i-hi', hand: 'known 1380, bills-hold absent -> 1440', r0: { time: T0 }, r1: { time: FIRST, billsHold: true }, r2: { time: NEXT, withPending: false, added: 0 }, expect: REFUSED, nextSurplus: 1440, checkBillsHold: true },
  { name: 'j', hand: 'known 1380, served absent, restart -> 1350', r0: { time: T0 }, r1: { time: FIRST, plan: null }, restart: true, r2: { time: NEXT, withPending: false, added: 90 }, expect: REFUSED, nextSurplus: 1350 },
  { name: 'k', hand: 'prior period 1380, p2 absent -> 1350', r0: { time: T0 }, r1: { time: P2_FIRST, plan: null, txDate: '2026-10-24', priorPeriodRows: true, idOffset: 100 }, r2: { time: P2_NEXT, withPending: false, added: 90, txDate: '2026-10-24', addDate: '2026-10-25', priorPeriodRows: true, idOffset: 100 }, expect: REFUSED, nextSurplus: 1350, keepKnownPlan: true, expiry: [P2_BEFORE, P2_RELEASE] },
  { name: 'l', hand: 'known 1380 (B 400), served absent -> 1300 (B 700, +0)', r0: { time: T0 }, r1: { time: FIRST, plan: null }, r2: { time: NEXT, plan: 700, withPending: false, added: 0 }, expect: REFUSED, nextSurplus: 1300 },
  { name: 'm', hand: 'stale 1500/500, R1 +120 absent -> 1440/560', r0: { time: T0, withPending: false, withPosted: false }, r1: { time: FIRST, plan: null }, r2: { time: NEXT, withPending: false, added: 0 }, expect: REFUSED, nextSurplus: 1440 },
  { name: 'n', hand: 'known 1380 (income 2000), served absent -> 1340 (income 1900, true 1280)', r0: { time: T0 }, r1: { time: FIRST, plan: null }, r2: { time: NEXT, income: 1900, withPending: false }, expect: REFUSED, nextSurplus: 1340, checkBlank: true },
  { name: 'o', hand: 'known 1380, restart, served absent -> 1350', r0: { time: T0 }, restartBeforeBlank: true, r1: { time: FIRST, plan: null }, r2: { time: NEXT, withPending: false, added: 90 }, expect: TAKEN, nextSurplus: 1350, checkBlank: true },
];

(async () => {
  let failed = 0;
  for (const v of variants) {
    try {
      let c, canonicalPlan;
      if (v.r0) {
        const zero = await read(v.r0);
        c = controller(zero.fixture);
        if (v.keepKnownPlan) canonicalPlan = zero.fixture.canonical.plan;
        const s0 = await show(c, zero);
        assert.equal(s0.admission, TAKEN, 'r0 admission');
        assert(Number.isFinite(s0.surplus), 'r0 finite surplus');
        if (v.checkBlank) assert.equal(s0.surplus, 1380, 'r0 known surplus');
        if (v.restartBeforeBlank) c = restart(c, zero.fixture);
      }
      const first = await read(v.r1);
      if (!c) c = controller(first.fixture);
      const s1 = await show(c, first);
      assert.equal(s1.admission, TAKEN, 'r1 admission');
      if (v.checkBlank) assert.equal(s1.surplus, null, 'r1 blank surplus');
      if (v.checkBillsHold) {
        assert.equal(first.result.data.liveOverlay.scopedCardRefresh, true, 'bills hold is scopedCardRefresh');
        assert.equal(first.result.admittedBillsHold, true, 'bills hold is admittedBillsHold');
        assert(s1.issues.includes('coverage-bills-backing-unconfirmed'), 'bills backing issue present');
        assert.equal(s1.surplus, null, 'bills hold withholds surplus');
        assert.equal(s1.surplusReason, 'The Bills balance cannot confirm card coverage.');
      }
      if (v.restart) c = restart(c, first.fixture);
      const next = await read({ ...v.r2, canonicalPlan });
      const incoming = figures(next.result.data);
      assert.equal(incoming.surplus, v.nextSurplus, `incoming surplus ${incoming.surplus} !== ${v.nextSurplus}`);
      const outcome = await show(c, next);
      let expiryNote = '0h';
      if (v.expect === REFUSED) {
        assert.equal(outcome.admission, REFUSED, `expected REFUSED, got ${outcome.admission}`);
        assert.equal(outcome.reason, CONFLICT, `expected ${CONFLICT}, got ${outcome.reason}`);
        const [tNear, tRel] = v.expiry || [BEFORE_RELEASE, RELEASE];
        const near = await show(c, await read({ ...v.r2, canonicalPlan, time: tNear }));
        const released = await show(c, await read({ ...v.r2, canonicalPlan, time: tRel }));
        assert.equal(near.admission, REFUSED, 'still refused at 23h59m');
        assert.equal(near.reason, CONFLICT, 'still conflict at 23h59m');
        assert.equal(released.admission, TAKEN, 'released at 24h');
        expiryNote = '24h';
      } else {
        assert.equal(outcome.admission, TAKEN, `expected TAKEN, got ${outcome.admission} (${outcome.reason})`);
        assert.equal(outcome.reason, null);
        assert.equal(outcome.surplus, v.nextSurplus);
      }
      console.log(`PASS ${v.name} | ${v.hand} | ${outcome.admission} (${expiryNote}) | S ${s1.surplus ?? 'absent'}->${incoming.surplus}`);
    } catch (err) {
      failed++;
      console.log(`FAIL ${v.name} | ${v.hand} | ${err.message}`);
    }
  }
  console.log(`${variants.length - failed}/${variants.length} passed`);
  if (failed) process.exitCode = 1;
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
