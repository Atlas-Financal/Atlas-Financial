'use strict';

const path = require('node:path');
const { ENGINE_PATHS } = require('./engine-scripts');
const { readForecastSource } = require('./engine-source');
const { sourceText } = require('../test-source-text');
const { findCrossingDateClaims } = require('../test-heloc-crossing-guard');

function historyWriterPattern() {
  const gap = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n]*\n)*`;
  const call = String.raw`(?:require(?:${gap}\.${gap}resolve)?|import)${gap}\(`;
  const keyword = String.raw`\b(?:import|from)\b`;
  const quote = String.raw`['"\x60]`;
  const specifier = String.raw`[^'"\x60\n$]*\/snapshot-balances(?:\.[cm]?js)?`;
  return new RegExp('(?:' + call + '|' + keyword + ')' + gap + quote + specifier + quote);
}

const prohibitions = {
  crossingDate: source => findCrossingDateClaims(source).length > 0,
  obsoleteBudgetCopy: /Spending outside the budget categories above/,
  historyReference: /snapshots\/|balance-history/,
  // Any literal module reference that resolves to the snapshot writer: whatever its relative prefix, quote style (a template
  // literal with no substitution included), `.js`/`.cjs`/`.mjs` suffix, call form (require, require.resolve, import(), static
  // import, side-effect import, export ... from) or comments and whitespace between the keyword and the path.
  historyWriter: historyWriterPattern(),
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
