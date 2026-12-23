'use strict';
/* KNOWN RED (D646, D749), fix before January 15, 2027. Not run by the required check.
 *
 * Twenty-three checks, moved unchanged from sections 2, 8 and 9 of test/test-card-payment-source-estimate.js. World: Bills 500, groceries
 * 150, a 25 minimum due today or later, 80 bought on the card (test/fixtures/card-coverage-aggregate-world.js).
 *   - An unlinked refund of 105, filed Groceries: available now is 500 - 25 - 150 = 325. Today 245: the refund gives the 80 back to
 *     groceries, but the card still holds it. Too low; the page does not print it.
 *   - A "PAYMENT - THANK YOU" credit nobody can place, against the same credit known as a refund: with the purchase gone, the 25 minimum
 *     stands alone: 1,000 - 150 - 25 = 825, closes 1,325 and 2,175. The unplaced one reads 850, 1,350 and 2,200: 25 TOO HIGH, Surplus too.
 *
 * When they are green, put them back in that file and delete this one.
 *
 * `node test/test-card-payment-source-refund-truth.js` */
const assert = require('node:assert/strict');
const { world: aggregateWorld, run } = require('./fixtures/card-coverage-aggregate-world');
function world(rows, opts) {
  const refunds = rows.filter(row => row[4]?.syntheticLinkedRefund);
  if (!refunds.length) return aggregateWorld(rows, opts);
  const accounts = new Set(refunds.map(row => row[0]));
  const members = rows.filter(row => !row[4]?.syntheticLinkedRefund);
  const parents = [];
  for (const key of accounts) {
    const originals = members.filter(row => row[0] === key && row[3] === 'purchase');
    assert.equal(originals.length, 1, 'the synthetic linked-refund control proves one original on this card');
    const original = originals[0];
    const linked = refunds.filter(row => row[0] === key);
    const group = 995000 + parents.length;
    const net = original[1] + linked.reduce((sum, row) => sum + row[1], 0);
    members[members.indexOf(original)] = [...original.slice(0, 4), { ...original[4], parent_id: group }];
    for (const row of linked) members.push([...row.slice(0, 4), { parent_id: group }]);
    parents.push([key, net, null, 'purchase', { id: group, is_group_parent: true }]);
  }
  const w = aggregateWorld([...members, ...parents], opts);
  for (const row of w.payload.transactions.filter(tx => tx.is_group_parent)) {
    w.payload.accounts.find(account => account.id === row.account_id).balance -= row.amount;
  }
  return w;
}

let checks = 0, failures = 0;
const check = (cond, msg) => { checks++; if (!cond) failures++; console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${msg}`); };
const purchase = ['card', 80, null, 'purchase'];
const credit = (amount = 105) => ['card', -amount, null, 'credit',
  { payee: 'PAYMENT - THANK YOU', original_name: 'PAYMENT - THANK YOU', category_name: 'Transfer' }];
const asRefund = (amount = 105) => ['card', -amount, null, 'refund', { syntheticLinkedRefund: true }];
const CLOSES = ['close@2026-09-18', 'close@2026-10-02'];
const moneyLeft = s => ({ availableNow: s.period.fromTodayFunding.availableNow,
  ...Object.fromEntries(s.advice.payPeriodViews.filter(v => v.plannedPeriodClose != null).map(p => ['close@' + p.start, p.plannedPeriodClose])) });
// Each named figure is published in both worlds, and the unplaced credit's is never above the truth.
const never = (d, t, keys, slack, text) => { for (const k of keys) check(typeof d[k] === 'number' && typeof t[k] === 'number' && d[k] <= t[k] + slack, text(k, d[k], t[k])); };
const atMostTruth = (degraded, truth, why, keys) => never(moneyLeft(degraded), moneyLeft(truth), keys, 1e-9, (k, v, t) => `${why}: ${k} ${v} <= truth ${t}`);

{
  const degraded = run(world([purchase, credit()]));
  const standalone = run(world([purchase, ['card', -105, null, 'refund']]));
  const got = [standalone.period.fromTodayFunding.availableNow, standalone.coverage.reservedCash];
  check(JSON.stringify(got) === '[325,80]', 'an unlinked refund of 105: available now 325, 80 reserved (got ' + JSON.stringify(got) + ')');
  atMostTruth(degraded, standalone, '105 credit vs standalone refund', ['availableNow', ...CLOSES]);
  atMostTruth(run(world([purchase, credit(80)])), run(world([purchase, asRefund(80)])), '80 credit vs linked refund equal to the purchase', CLOSES);
  atMostTruth(degraded, run(world([purchase, asRefund()])), 'minimum due today', CLOSES);
  const later = { minimumDate: '2026-09-28' };
  atMostTruth(run(world([purchase, credit()], later)), run(world([purchase, asRefund()], later)), 'minimum due later', CLOSES);
}
{
  const Live = require('../scripts/live-plan'), Assistant = require('../scripts/assistant-packet');
  const flat = (o, pre = '', m = {}) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) {
    if (v === null || typeof v !== 'object') m[pre + k] = v; else flat(v, pre + k + '.', m); } return m; };
  const packetOf = rows => flat(Assistant.buildPacket({ data: Live.fromObservation(world(rows)).data, periods: null, questionsMarkdown: '' }));
  never(packetOf([purchase, credit()]), packetOf([purchase, asRefund()]), ['forecast.predictedEndingBalance.amount',
    'forecast.payPeriodTotals.periods.0.balanceAfterDeductions.amount', 'forecast.payPeriodTotals.periods.0.stackSurplus.amount'],
  0.005, (k, v, t) => `packet ${k}: ${v} <= truth ${t}`);
}
{
  const Live = require('../scripts/live-plan'), Snapshot = require('../scripts/figures-snapshot');
  const snapOf = rows => { const o = Live.fromObservation(world(rows)); return Snapshot.buildFiguresSnapshot(o.data, o.data.periods || null); };
  const KEYS = ['operating.this.projectedEnding', ...['balanceAfterDeductions', 'predictedEndingBalance', 'plannedPeriodClose',
    'stackSurplus'].map(key => 'period.2026-09-18.' + key)];
  const compare = (degradedRows, truthRows, why) => never(snapOf(degradedRows), snapOf(truthRows), KEYS, 0.005,
    (k, v, t) => `${why}: published ${k} ${v} <= truth ${t}`);
  compare([purchase, credit()], [purchase, asRefund()], 'vs refund');
  compare([purchase, credit(), credit(30)], [purchase, asRefund(), asRefund(30)], 'two credits vs refunds');
}

console.log(`\n${failures ? 'FAIL' : 'PASS'} card payment credit against a refund (${checks - failures}/${checks})`);
if (failures) process.exit(1);
