'use strict';
// The real worker and publication code, with an invented provider and no disk or network evidence.
const assert = require('node:assert/strict');
const { A, B, F, Memory, active, advise, at, controller, observe, tx, worker, world } = require('./lib/test-admission-b-world');

const FIRST = '2026-10-14T18:00:00.000Z';
const NEXT = '2026-10-14T19:00:00.000Z';

async function reading(time, withCardPurchase = true) {
  at(time);
  const w = world({ date: '2026-10-14', plan: 400, bank: 2000 });
  w.income[0].amount = 2000;
  for (const row of w.transactions) row.amount = '-2000.00';
  // 2,000 of income less 500 and 120 of purchases. Spending exceeds the 400 Budget.
  tx(w, B, 500, { payee: 'Invented grocer' }, { id: 95500 });
  if (withCardPurchase) tx(w, A, 120, { payee: 'Invented shop' }, { id: 95501 });
  const fixture = observe(w, (payload, canonical) => {
    payload.fetchedAt = time;
    // Force the worker's Budget recommendation instead of the trust packet's expected scenario.
    canonical.plan.defaults = { ...canonical.plan.defaults, scenario: 'conservative' };
  });
  return { fixture, result: await worker(fixture) };
}

async function trace(run) {
  const recommend = F.recommend, remembered = [];
  F.recommend = (...args) => {
    if (new Error().stack.includes('at rememberKnown ')) remembered.push(args[2]);
    return recommend(...args);
  };
  try { return { value: await run(), remembered }; }
  finally { F.recommend = recommend; }
}

async function main() {
  const { fixture, result } = await reading(FIRST);
  assert(result.check.qualified && Memory.completeTransactionCohort(result.data));
  const first = await trace(() => controller(fixture).page(result));
  const view = active(advise(first.value.data));
  assert.equal(view.stackSummary.surplus.amount, 1380);
  assert.equal(view.budgetProgress.household.actual.amount, 620);
  assert.equal(first.remembered.length, 0, 'an exact worker answer should replace the publication Forecast');
  assert(Memory.completeTransactionCohort(first.value.data));

  const withoutFigures = structuredClone(result);
  delete withoutFigures.readingFigures;
  const missing = await trace(() => controller(fixture).page(withoutFigures));
  assert.equal(missing.remembered.length, 1, 'publication must calculate when the worker sends no figures');
  assert.deepEqual(missing.value.data, first.value.data);

  const held = controller(fixture);
  await held.page(result);
  const saved = held.mem.exportClear();
  const second = await reading(NEXT, false);
  const changed = second.result.data.liveOverlay.currentPeriodActuals;
  assert(changed.syncEvidence.some(row => row.id === A && row.syncEvidence === 'proven'));
  // A silent card forces publication to carry its prior purchase back into the packet.
  changed.syncEvidence.find(row => row.id === A).syncEvidence = 'unknown';
  const published = await trace(() => held.page(second.result, second.fixture.canonical));
  assert.equal(published.remembered.length, 1, 'publication must calculate against the carried rows');
  assert(published.remembered[0].currentPeriodActuals.transactions.some(row => row.id.startsWith('kept-') && row.amount === 120));
  const kept = held.mem.exportClear();
  assert(!Object.hasOwn(kept, 'readingFigures'), 'worker figures must never be saved');
  assert.equal(active(advise(kept.data)).budgetProgress.household.actual.amount, 620);

  const restored = controller(fixture);
  assert(restored.mem.restoreClear(saved));
  const restoration = await trace(() => restored.page(second.result, second.fixture.canonical));
  assert.equal(restoration.remembered.length, 2, 'a restored reading must recover its own figures and recompute carried rows');
  console.log('PASS exact worker figures, absent figures, carried rows and restored picture');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
