'use strict';

const path = require('node:path');
const { ENGINE_PATHS } = require('./engine-scripts');
const { readForecastSource } = require('./engine-source');
const { sourceText } = require('../test-source-text');
const { findCrossingDateClaims } = require('../test-heloc-crossing-guard');

const prohibitions = {
  crossingDate: source => findCrossingDateClaims(source).length > 0,
  obsoleteBudgetCopy: /Spending outside the budget categories above/,
  historyReference: /snapshots\/|balance-history/,
  // Any module reference that resolves to the snapshot writer, whatever its relative prefix.
  historyWriter: /(?:require\s*\(|import\s*\(|\bimport\s+|\bfrom\s+)\s*['"][^'"\n]*\/snapshot-balances(?:\.js)?['"]/,
  reserveWording: /emergency reserve/i,
  balancingAdjustment: /leftover\s*=\s*operatingCash|plugAdjustment|forceEqual|balancingPlug\s*=/,
};

function readPublicScript(file) {
  return readForecastSource(path.join(__dirname, '..', '..', file));
}

// Run each prohibition within a single shipped file and report only the owning paths.
function checkEngineSources(ok, forbidden, label, read = readPublicScript) {
  const files = ENGINE_PATHS.filter(file => {
    const source = sourceText(read(file));
    return typeof forbidden === 'function' ? forbidden(source) : source.search(forbidden) !== -1;
  });
  ok(files.length === 0, files.length ? label + ' (' + files.join(', ') + ')' : label);
}

module.exports = { checkEngineSources, prohibitions };
