'use strict';
/* #1978: the figures check records the SAME default Road Ahead trajectory the Budget page and the assistant
 * publish (one fact, one home): status, weekly setting and every month's cash. Invented ledger only.
 *
 *   1. with and without optional spending history, every planning.trajectory.* cash/status/weekly field of the
 *      figures snapshot equals the assistant packet's published trajectory;
 *   2. mutation: the old partial option set (periods, extra facilities, card coverage only) gives a different
 *      answer on this input, so the comparison can fail; and the collector source no longer builds that set.
 * `node test/test-figures-trajectory-matches-road-ahead.js` */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { world } = require('./ledger-simulator/household');
const { build } = require('./ledger-simulator/habits');
const { observation } = require('./ledger-simulator/replay');
const { loadStackPage } = require('./lib/budget-page-harness');
const F = require('../public/forecast');
const A = require('../scripts/assistant-packet');
const S = require('../scripts/figures-snapshot');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' — ' + detail : '')); checks++; console.log('  PASS  ' + label); };

(async () => {
  const day = 5;
  const raw = build(73, 'card-noted', day);
  const debit = raw.rows.find(r => r.key === 'bills'), receipt = raw.rows.find(r => r.key === 'card');
  const rows = [
    { id: debit.id, key: 'bills', when: day, sync: day, cents: 6200, label: 'Payment, Transfer', payee: 'ZZ123 TFR-TO C/C', notes: debit.notes },
    { id: receipt.id, key: 'card', when: day, sync: day, cents: -6200, label: 'Credit Card Payment', payee: 'PAYMENT - THANK YOU' },
  ];
  const events = [{ start: day, rows, entries: rows.map(r => ({ key: r.key, id: r.id, cents: r.cents, day })) }];
  const { data: served } = await observation(73, day, events, undefined, world(73, day, events));
  // The household's dated-opening shape: the overlay is not applied and says why (invented wording).
  const staleOpening = { ...served, liveOverlay: { ...(served.liveOverlay || {}), applied: false, operatingPlan: 'dated-opening', reason: 'Invented: the dated opening is stale.' } };
  delete staleOpening.liveOverlay.observedAsOf; delete staleOpening.liveOverlay.effectiveAsOf;
  const variants = [['served', served], ['stale dated opening', staleOpening]];
  const prefix = 'planning.trajectory.';
  let mutantDiffered = false;

  for (const [vname, data] of variants) for (const periods of [null, { asOf: data.meta.asOf, periods: { ytd: { label: 'Invented', months: 6, spending: [{ label: 'Groceries', total: 1800 }] } } }]) {
    const tag = vname + ', ' + (periods ? 'with history' : 'without history');
    const page = await loadStackPage({ data, periods });
    ok(page.status() === 'rendered', `${tag}: page rendered`);
    const advice = page.context().recommendation;
    const assistant = A.buildPacket({ data, periods, questionsMarkdown: '', env: {} }).planning.trajectory;
    const figures = S.buildFiguresSnapshot(data, periods);

    ok(figures[prefix + 'status'] === assistant.status, `${tag}: status matches the published trajectory`, `${figures[prefix + 'status']} vs ${assistant.status}`);
    console.log(`  info  ${tag}: published status ${assistant.status}, weekly ${assistant.weeklyVariable}`);
    if (vname === 'served') ok(assistant.status === 'ready', `${tag}: the published trajectory is available`);
    if (assistant.status !== 'ready') { ok(figures[prefix + 'weeklyVariable'] === undefined && Object.keys(figures).every(k => !k.startsWith(prefix) || k === prefix + 'status' || k === prefix + 'reason'), `${tag}: nothing is recorded beyond the withheld status`); continue; }
    const road = F.baselineTrajectory(data.plan, data.debts, F.budgetAsOf(data), F.budgetTrajectoryInputs(data, advice, { periods, weekly: advice.weekly, weeklyOverride: null, settlementEvidence: null }));
    // The served page's own advice (not the collector's) is the oracle for where the weekly figure comes from.
    ok(figures[prefix + 'weeklyVariable.source'] === road.weeklyVariable.source, `${tag}: weekly source matches the page's (${road.weeklyVariable.source})`);
    ok(figures[prefix + 'weeklyVariable'] === assistant.weeklyVariable, `${tag}: weekly setting matches the assistant packet`);
    ok(figures[prefix + 'weeklyVariable'] === road.weeklyVariable.amount, `${tag}: weekly setting matches the Forecast walk`);
    ok(assistant.months.length > 0, `${tag}: months published`);
    for (const m of assistant.months) {
      const p = prefix + m.month + '.cash.';
      ok(figures[p + 'status'] === m.cash.status, `${tag}: ${m.month} cash status matches`);
      ok(figures[p + 'amount'] === m.cash.amount, `${tag}: ${m.month} cash amount matches`, `${figures[p + 'amount']} vs ${m.cash.amount}`);
    }

    // Mutant: the old partial option set.
    const old = F.baselineTrajectory(data.plan, data.debts, data.meta.asOf, {
      periods, extraFacilities: data.revolvingExtra, cardCoverageInputs: F.budgetRecommendInputs(data, { periods }),
    });
    const oldCash = old.status === 'ready' ? old.months[0].cash.amount : undefined;
    if (old.status !== assistant.status || oldCash !== assistant.months[0].cash.amount) mutantDiffered = true;
  }
  ok(mutantDiffered, 'mutation: the old partial option set disagrees with the published trajectory on this input');

  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'figures-snapshot.js'), 'utf8');
  ok(/F\.budgetTrajectoryInputs\(/.test(src), 'collector reads the shared Budget trajectory adapter');
  ok(!/F\.baselineTrajectory\([^)]*\{\s*periods,\s*extraFacilities/.test(src), 'collector no longer builds the partial option set');
  console.log(`\n${checks} checks passed`);
})().catch(e => { console.error(e); process.exit(1); });
