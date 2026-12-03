'use strict';
// #727: Forecast on invented inputs with no usable optional funding copy or options keeps the whole gap unfunded.
// Independent fixture arithmetic: 3,000 buffer - 1,110 zero-spend floor =
// 1,890 unfunded. Missing presentation copy must never stop the later refusal. The previous Budget page's entry
// (its refusal, hold wording and funding rerender) was removed with that page (C1 S7); the Forecast publication
// those entries drew from is what is asserted here.
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const fx = require('./fixtures/budget-surface-data');

const SHAPES = [
  ['absent funding', plan => { delete plan.funding; }],
  ['null funding', plan => { plan.funding = null; }],
  ['empty options', plan => { plan.funding = { heading: 'Invented heading', note: 'Invented note', options: [] }; }],
  ['missing options', plan => { plan.funding = { heading: 'Invented heading', note: 'Invented note' }; }],
  ['null options', plan => { plan.funding = { heading: 'Invented heading', note: 'Invented note', options: null }; }],
];

function input(shape) {
  const data = fx.served({ withheldSavings: true });
  data.plan.defaults.targetBuffer = 3000;
  shape(data.plan);
  return data;
}

for (const [label, shape] of SHAPES) {
  test(`${label}: the gap stays fully unfunded with no funding parts or sources`, () => {
    const data = input(shape);
    const before = JSON.stringify(data);
    const advice = F.recommend(data.plan, data.meta.asOf, {
      targetBuffer: 3000, fundingSources: data.plan.funding && data.plan.funding.options,
    });
    assert.equal(advice.gap.amount, 1890);
    assert.equal(advice.funding.shortfall, 1890);
    assert.deepEqual(advice.funding.parts, []);
    assert.deepEqual(advice.funding.sources, []);
    assert.deepEqual(advice.simOptions.injections || [], []);
    assert.equal(JSON.stringify(data), before, `${label}: served input is unchanged`);
  });
}
