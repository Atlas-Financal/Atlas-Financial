'use strict';
// Archive capture and projection keep Forecast's closing trust. The ledger simulator covers live historical surplus.
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
let checks = 0;
const ok = (value, label) => { assert.ok(value, label); checks++; };
// 7. The archive's capture and projection never load page code, so the
// estimated label cannot reach a captured record or the reality check.
const loaded = () => Object.keys(require.cache).map(file => path.relative(ROOT, file).split(path.sep).join('/'));
require('../scripts/private-period-history');
require('../scripts/private-period-history-postgres');
ok(!loaded().some(file => /^public\/(stack-waterfall|stack-boot|stack-shell|app)\.js$/.test(file)), 'capture and projection load no page renderer');
const { input, capture } = require('./fixtures/private-period-history-input');
const Pg = require('../scripts/private-period-history-postgres');
const record = capture(input({ day: '2030-02-15', kind: 'closing' }));
const projected = Pg.project(record);
ok(projected.content.publication.balanceAfterDeductionsTrust === record.content.publication.balanceAfterDeductionsTrust,
  'a captured close keeps Forecast\'s native trust');
ok(!JSON.stringify(projected).includes('reconstructed'), 'no reconstruction label is captured');

console.log('PASS archive projection keeps Forecast trust: ' + checks + ' checks');
