'use strict';

const assert = require('node:assert/strict');
const { ENGINE_PATHS } = require('./lib/engine-scripts');
const { checkEngineSources, prohibitions } = require('./lib/engine-source-guard');

const facade = 'public/forecast.js';
const ledger = 'public/forecast-ledger-reading.js';
const waterfall = 'public/forecast-period-waterfall.js';
for (const owner of [facade, ledger, waterfall]) assert.ok(ENGINE_PATHS.includes(owner));

function expectOwners(matcher, inputs, owners) {
  const reads = [];
  const reports = [];
  checkEngineSources((pass, message) => reports.push([pass, message]), matcher, 'invented source guard', file => {
    reads.push(file);
    return inputs.get(file) || '';
  });
  assert.deepEqual(reads, ENGINE_PATHS, 'read each shipped source by its own path');
  assert.deepEqual(reports, [[owners.length === 0, owners.length
    ? 'invented source guard (' + owners.join(', ') + ')' : 'invented source guard']]);
}

const probes = [
  [prohibitions.crossingDate, '// The invented line crosses its limit on 12 March.'],
  [prohibitions.obsoleteBudgetCopy, '// Spending outside the budget categories above'],
  [prohibitions.historyReference, "const sample = 'snapshots/invented';"],
  [prohibitions.historyReference, "const sample = 'balance-history';"],
  [prohibitions.historyWriter, "require('./scripts/snapshot-balances');"],
  [prohibitions.historyWriter, "require('../scripts/snapshot-balances');"],
  [prohibitions.historyWriter, 'require("../scripts/snapshot-balances.js");'],
  [prohibitions.historyWriter, "import('../../scripts/snapshot-balances');"],
  [prohibitions.historyWriter, "import writer from '../scripts/snapshot-balances.js';"],
  [prohibitions.historyWriter, 'require(`../scripts/snapshot-balances`);'],
  [prohibitions.historyWriter, "require(/* invented note */ '../scripts/snapshot-balances');"],
  [prohibitions.historyWriter, "require(// invented note\n'../scripts/snapshot-balances');"],
  [prohibitions.historyWriter, "require /* invented note */ ('../scripts/snapshot-balances');"],
  [prohibitions.historyWriter, "require.resolve('../scripts/snapshot-balances.js');"],
  [prohibitions.historyWriter, 'import(`../../scripts/snapshot-balances`);'],
  [prohibitions.historyWriter, "import '../scripts/snapshot-balances.mjs';"],
  [prohibitions.historyWriter, "import writer from /* invented note */ '../scripts/snapshot-balances';"],
  [prohibitions.historyWriter, "export { writer } from '../scripts/snapshot-balances.cjs';"],
  [prohibitions.reserveWording, '// Emergency Reserve'],
  [prohibitions.balancingAdjustment, 'const balancingPlug = 0;'],
];

// The two helper/label classifiers and the case-insensitive token classifier
// pass their existing expressions to this same guard. Use invented identifiers here.
for (const kind of ['Alpha', 'Beta']) {
  const matcher = new RegExp('function invented' + kind + '|Invented Vendor \\| ' + kind);
  probes.push([matcher, 'function invented' + kind + '() {}']);
  probes.push([matcher, '// Invented Vendor | ' + kind]);
}
probes.push([/inventedClassifierMarker/i, '// INVENTEDCLASSIFIERMARKER']);

for (const [matcher, text] of probes) {
  expectOwners(matcher, new Map(), []);
  expectOwners(matcher, new Map([[facade, text]]), [facade]);
  expectOwners(matcher, new Map([[ledger, text]]), [ledger]);
}
// Other module references are left alone.
for (const control of ["require('../scripts/periods');", "require('./snapshot-balances-invented');", "require('../scripts/not-snapshot-balances');",
  // A path built at run time is out of scope: only literal specifiers are references.
  "require(`../scripts/${invented}/snapshot-balances`);", "require(base + '/snapshot-balances');"]) {
  expectOwners(prohibitions.historyWriter, new Map([[facade, control]]), []);
}
const first = '// The invented line crosses its limit.';
const second = '// 12 March';
assert.ok(prohibitions.crossingDate(first + '\n' + second), 'concatenation would manufacture a crossing date');
expectOwners(prohibitions.crossingDate, new Map([[ledger, first], [waterfall, second]]), []);

// A genuine match in two owners reports both in shipped order. A page script is outside this scan.
const text = '// Invented Marker';
const owners = ENGINE_PATHS.filter(file => file === ledger || file === waterfall);
expectOwners(/Invented Marker/, new Map([[ledger, text], [waterfall, text], ['public/stack-shell.js', text]]), owners);

console.log('PASS whole-engine source guards');
