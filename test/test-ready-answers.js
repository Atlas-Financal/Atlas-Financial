'use strict';
// A written answer (scripts/ready-answers.js) counts only for the very same question, and only over one publication.
const assert = require('node:assert/strict'), { test } = require('node:test');
const Forecast = require('../public/forecast'), Ready = require('../scripts/ready-answers');
const H = require('./lib/refresh-household/house');
const canonical = H.canonical(), asOf = '2026-10-05';
const options = change => ({ ...Forecast.budgetRecommendInputs({ plan: canonical.plan, meta: { asOf } }), ...change });
// Marks the written answer, so that a test can tell it from Forecast's own.
const written = (given = options()) => {
  const worker = Ready.writer(), answer = worker.recommend(canonical.plan, asOf, given);
  return { answer, list: worker.list.map(([name, own]) => [name, { ...own, written: true }]) };
};
test('the same question gets the written answer, which is what Forecast says', () => {
  const ready = Ready.create(), { answer, list } = written();
  ready.add(list);
  const got = ready.recommend(structuredClone(canonical.plan), asOf, structuredClone(options()));
  assert.equal(got.written, true);
  assert.deepEqual(got.payPeriodViews, Ready.asked(canonical.plan, asOf, options()).payPeriodViews);
  assert.ok(answer.payPeriodViews.some(view => view.role === 'active' && view.stackSummary));
});
test('the sign that a period cannot hold a waiting card payment is kept in the answer', () => {
  const own = Forecast.recommend;
  try {
    for (const unread of [true, false]) {
      Forecast.recommend = () => ({ payPeriodViews: [{ role: 'active', start: 'a', end: 'b', stackSummary: {}, ...(unread ? { cardWaitsUnread: true } : {}) }] });
      const worker = Ready.writer(), ready = Ready.create();
      for (const ask of [Ready.asked, worker.recommend, ready.recommend]) {
        assert.equal(ask(canonical.plan, asOf, options()).payPeriodViews[0].cardWaitsUnread, unread ? true : undefined);
      }
    }
  } finally { Forecast.recommend = own; }
});
test('any difference in the plan, the day or an input is another question', () => {
  const ready = Ready.create();
  ready.add(written().list);
  const plan = structuredClone(canonical.plan);
  plan.bills[0].amount = (plan.bills[0].amount || 0) + 0.01;
  assert.equal(ready.recommend(plan, asOf, options()).written, undefined);
  assert.equal(ready.recommend(canonical.plan, '2026-10-06', options()).written, undefined);
  for (const change of [{ waitingEstimateEnds: [] }, { invented: undefined }, { invented: null }, { invented: -0 }]) {
    assert.equal(ready.recommend(canonical.plan, asOf, options(change)).written, undefined, JSON.stringify(change));
  }
});
test('nothing and undefined, 0 and -0, and data that is not plain are told apart', () => {
  for (const [one, other] of [[{ a: undefined }, {}], [{ a: 0 }, { a: -0 }], [{ a: null }, { a: NaN }]]) {
    const ready = Ready.create();
    ready.add(written(options({ invented: one })).list);
    assert.equal(ready.recommend(canonical.plan, asOf, options({ invented: one })).written, true);
    assert.equal(ready.recommend(canonical.plan, asOf, options({ invented: other })).written, undefined);
  }
  assert.equal(written(options({ invented: new Map() })).list.length, 0);
});
test('an answer lasts over one publication and the save of its picture', () => {
  const ready = Ready.create();
  ready.add(written().list);
  ready.published();
  assert.equal(ready.recommend(canonical.plan, asOf, options()).written, true);
  ready.published();
  assert.equal(ready.recommend(canonical.plan, asOf, options()).written, undefined);
});
test('a question that Forecast cannot answer fails as it does without a worker', () => {
  const ready = Ready.create(), worker = Ready.writer();
  assert.throws(() => worker.recommend(null, asOf, options()));
  assert.equal(worker.list.length, 0);
  assert.throws(() => ready.recommend(null, asOf, options()));
});
