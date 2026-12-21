'use strict';
// SEAM1-r3 no-collateral drill, emit half (copy of drill-emit.cjs + real-shape worlds) (read-only; invented ACC1-ext + ACC2 fixtures only).
// For one tree, every ACC1-ext and ACC2 world on both paths (U: data as observed; S: liveOverlay.scopedCardRefresh = true):
// every published leaf of the current pay-period view, the advice-level cash / permission / coverage publication, and every
// rendered Stack field the ACC2 collector reads. One JSON line per world x path on stdout.
// Usage (from worker-runs): node --permission --allow-fs-read=. --require ./ACC2-r1/offline.cjs SEAM1-r1/scripts/drill-emit-r3.cjs <tree>
const path = require('node:path');
const TREE = path.resolve(process.argv[2]);
const L1 = require('./acc1-world-lib.cjs'); // bound to argv[2]
const L2 = require('./acc2-world-lib.cjs')(TREE);
const F = L2.F;
const R = require('./acc2-render-lib.cjs')(path.join(TREE, 'public'), F);
if (path.resolve(L1.TREE) !== TREE) throw new Error('ACC1 library bound to a different tree');

const ADVICE_KEYS = ['paydayAllocation', 'weekly', 'currentPeriodAction', 'operatingPlanNote', 'cardPurchaseCoverage',
  'availableNow', 'paydaySweep', 'scopedCardRefresh', 'sharedCardRefresh', 'cardCoverageUnavailable', 'operatingPlanUnavailable'];
function leaves(node, prefix, out) {
  if (node === null || typeof node !== 'object') { out[prefix] = node === undefined ? '<undefined>' : node; return out; }
  const keys = Object.keys(node);
  if (!keys.length) { out[prefix] = Array.isArray(node) ? '[]' : '{}'; return out; }
  for (const k of keys) leaves(node[k], prefix ? prefix + '.' + k : k, out);
  return out;
}
function snapshot(set, world, base, mode) {
  const data = JSON.parse(JSON.stringify(base));
  if (mode === 'S') data.liveOverlay = { ...(data.liveOverlay || {}), scopedCardRefresh: true };
  const asOf = F.budgetAsOf(data);
  const advice = F.recommend(data.plan, asOf, F.budgetRecommendInputs(data));
  const view = advice.payPeriodViews.find(v => v.timelineRole === 'current');
  const rendered = R.collectActuals({ data, advice, view, asOf }, R.renderStack({ data, advice, view, asOf }));
  for (const k of Object.keys(rendered)) if (k.startsWith('(debug')) delete rendered[k];
  const out = {};
  leaves(JSON.parse(JSON.stringify(view)), 'view', out);
  leaves(JSON.parse(JSON.stringify(Object.fromEntries(ADVICE_KEYS.map(k => [k, advice[k] === undefined ? '<undefined>' : advice[k]])))), 'advice', out);
  leaves(JSON.parse(JSON.stringify(rendered)), 'page', out);
  const ftf = view.fromTodayFunding;
  const classes = {
    missingTarget: Array.isArray(view.householdBudget) && view.householdBudget.some(r => r && r.targetMissing === true),
    pendingCashUnknown: !!(ftf && ftf.status === 'unavailable' && Array.isArray(ftf.evidenceFailures)
      && ftf.evidenceFailures.some(f => f && f.code === 'pending-cash-unresolved')),
  };
  return { set, world, path: mode, classes, leaves: out };
}
const emit = (set, world, spec, observe) => {
  let base;
  try { base = observe(spec); } catch (e) { process.stdout.write(JSON.stringify({ set, world, path: 'U', error: String(e && e.message) }) + '\n'); return; }
  for (const mode of ['U', 'S']) {
    try { process.stdout.write(JSON.stringify(snapshot(set, world, base, mode)) + '\n'); }
    catch (e) { process.stdout.write(JSON.stringify({ set, world, path: mode, error: String(e && e.message) }) + '\n'); }
  }
};
for (const fx of L1.FIX.fixtures) for (const [id, spec] of Object.entries(fx.worlds)) emit('ACC1', id, spec, L1.observeWorld);
for (const fx of L2.FIX.fixtures) for (const [id, spec] of Object.entries(fx.worlds)) emit('ACC2', id, spec, L2.observeWorld);
// SEAM1-r3: the real-shape worlds (packet variants + sealed (i)-(v)), observed through the live-plan observation.
const RS = require('./realshape-lib-r3.cjs')(TREE);
for (const name of Object.keys(RS.V)) emit('REALSHAPE', name, name, n => RS.observe(n));
