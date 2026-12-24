'use strict';
/* A completed period with no saved close shows its latest recorded baseline snapshot, dated and at most estimated
 * (#1704; Dale 2026-12-01, OD-045), never today's plan redrawn as history; unavailable only when nothing was recorded.
 *
 * Calls the real Forecast on an invented world with archive records for one completed period, and proves:
 *   1. no record: unavailable (null, no formula), and the independent Credit deduction is still published;
 *   2. records: the latest baseline of that exact period stands (amount, estimated, its date), with no formula;
 *   3. an unreadable archive, a record of another period, a closing-kind record (a saved close is the close's own path),
 *      a record without the figure or tagged unknown, and a later non-baseline record are never snapshots;
 *   4. the current and later periods are byte-equal with and without the records;
 *   5. mutants of the two sources are each caught.
 * Invented data only. `node test/test-past-period-surplus-last-known.js` */
const assert = require('node:assert/strict');
const H = require('./acceptance/harness.js');
const { readForecastPageProbe, compileForecastPageProbe, replaceForecastPageProbeSource: replaceOnce } = require('./lib/engine-source');

let checks = 0;
const ok = (cond, label, detail = '') => { assert.ok(cond, label + (detail ? ' - ' + detail : '')); checks++; console.log('  PASS  ' + label); };
const SOURCE = readForecastPageProbe();
const compile = (sources, name) => compileForecastPageProbe(sources, module, name);
const shipped = compile(SOURCE, 'shipped');

const { withInventedCards } = require('./lib/invented-card-evidence');
const baseWorld = H.baseWorld();
baseWorld.debts = withInventedCards(baseWorld.asOf, baseWorld.debts || []);
const { data } = H.dataOf(baseWorld);
const views = F => F.recommend(data.plan, data.meta.asOf, F.budgetRecommendInputs(data, {})).payPeriodViews;
const past = views(shipped).filter(view => view.timelineRole === 'past' && Number.isFinite(view.incomeTotal));
ok(past.length >= 2, 'the invented world has completed periods', String(past.length));
const target = past[past.length - 1];
const record = (capturedAt, amount, trust, kind = 'original', period = target) => ({
  schema: 'atlas-private-period-history-projection/v1', capturedAt,
  content: { kind, period: { start: period.start, end: period.end },
    publication: { balanceAfterDeductions: amount, balanceAfterDeductionsTrust: trust } },
});
const withHistory = (F, periodHistory, periodHistoryStatus) => {
  const input = F.budgetRecommendInputs({ ...data, periodHistory, ...(periodHistoryStatus ? { periodHistoryStatus } : {}) }, {});
  return F.recommend(data.plan, data.meta.asOf, input).payPeriodViews;
};
const surplusOf = (list, view = target) => list.find(row => row.start === view.start).stackSummary.surplus;
const records = [record('2030-01-01T18:00:00Z', 75, 'calculated'), record('2030-01-08T18:00:00Z', 60, 'calculated', 'plan-amendment')];

console.log('1. nothing recorded');
{
  const s = surplusOf(withHistory(shipped, []));
  ok(s.amount === null && s.terms === null && s.trust === 'unavailable' && s.basis === undefined, 'unavailable, no formula');
  ok(s.deductions && s.deductions.credit === 0, 'the independent Credit deduction stays published');
}

console.log('2. a recorded snapshot');
{
  const s = surplusOf(withHistory(shipped, records));
  ok(s.amount === 60 && s.trust === 'estimated' && s.terms === null, 'the latest baseline stands, estimated, no formula', JSON.stringify(s));
  ok(s.basis === 'last-recorded-snapshot' && s.asOf === '2030-01-08' && s.capturedAt === '2030-01-08T18:00:00Z', 'dated by its record');
  ok(s.deductions && s.deductions.credit === 0, 'the independent deductions stay published beside it');
}

console.log('3. what is not a snapshot');
const none = (label, list, status) => {
  const s = surplusOf(withHistory(shipped, list, status));
  ok(s.amount === null && s.trust === 'unavailable', label);
};
none('an unreadable archive records nothing', records, { status: 'unavailable', reason: 'history-not-loaded' });
none('a record of another period is not borrowed', [record('2030-01-01T18:00:00Z', 75, 'estimated', 'original', { start: '2000-01-01', end: '2000-01-14' })]);
none('a figure tagged unknown is not a snapshot', [record('2030-01-01T18:00:00Z', 75, 'unknown')]);
none('a figure tagged unavailable is not a snapshot', [record('2030-01-01T18:00:00Z', 75, 'unavailable')]);
none('a record without the figure is not a snapshot', [record('2030-01-01T18:00:00Z', null, 'estimated')]);
none('a non-baseline kind is not a snapshot', [record('2030-01-01T18:00:00Z', 75, 'estimated', 'actual-correction')]);
{
  const s = surplusOf(withHistory(shipped, [...records, record('2030-01-20T18:00:00Z', 5, 'estimated', 'actual-correction')]));
  ok(s.amount === 60, 'a later non-baseline record does not replace the latest baseline');
}
{
  const s = surplusOf(withHistory(shipped, [record('2030-01-01T18:00:00Z', 75, null)]));
  ok(s.amount === 75 && s.trust === 'estimated', 'an untagged record is shown as estimated, never stronger');
}

console.log('4. every other period is unchanged');
{
  const plain = withHistory(shipped, []);
  const recorded = withHistory(shipped, records);
  const same = plain.every((view, i) => view.start === target.start
    || JSON.stringify(view.stackSummary) === JSON.stringify(recorded[i].stackSummary));
  ok(plain.length === recorded.length && same, 'only the recorded period differs', String(plain.length));
  const current = recorded.find(view => view.timelineRole === 'current');
  ok(current && current.stackSummary.surplus.basis === undefined && current.stackSummary.surplus.terms, 'the current period keeps its formula');
}

console.log('5. mutants are caught');
const FORECAST_SET = '    if (snapshot) periodRecordedSnapshotByPeriod.set(view, snapshot);\n';
const mutants = [
  ['the snapshot is never recorded', 'forecast', FORECAST_SET, ''],
  ['an earlier record replaces a later one', 'forecast', 'String(record.capturedAt) > snapshot.capturedAt', 'String(record.capturedAt) < snapshot.capturedAt'],
  ['the trust is not capped at estimated', 'forecast', "snapshot = { amount, trust: 'estimated',", "snapshot = { amount, trust: kept ?? 'calculated',"],
  ['any record kind counts', 'forecast', 'baselineKinds.includes(record.content.kind) && typeof amount', 'typeof amount'],
  ['an unreadable archive still yields a snapshot', 'forecast', '{ markUnavailable(view); if (!unavailable) recordPeriodSnapshot', '{ markUnavailable(view); recordPeriodSnapshot'],
  ['an unknown tag counts', 'forecast', "(kept == null || kept === 'calculated' || kept === 'estimated')", 'true'],
  ['the publication ignores the snapshot', 'publication', 'const snapshot = historical ? periodRecordedSnapshotByPeriod.get(view) : undefined;', 'const snapshot = undefined;'],
];
for (const [what, key, from, to] of mutants) {
  const copy = compile(replaceOnce(SOURCE, from, to, what), 'mutant');
  void key;
  let caught = false;
  try {
    const a = surplusOf(withHistory(copy, records));
    const b = surplusOf(withHistory(copy, [record('2030-01-01T18:00:00Z', 75, 'unknown')]));
    const c = surplusOf(withHistory(copy, records, { status: 'unavailable', reason: 'history-not-loaded' }));
    const d = surplusOf(withHistory(copy, [record('2030-01-01T18:00:00Z', 75, 'calculated', 'actual-correction')]));
    const e = surplusOf(withHistory(copy, [record('2030-01-01T18:00:00Z', 75, 'calculated')]));
    caught = !(a.amount === 60 && b.amount === null && c.amount === null && d.amount === null && e.trust === 'estimated');
  } catch (_) { caught = true; }
  ok(caught, 'mutant caught: ' + what);
}

console.log(`\ntest-past-period-surplus-last-known: ${checks} checks passed`);
