'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { PAGE_PUBLICATION_SCRIPT, FORECAST_BILLS_SCRIPT, FORECAST_SAVINGS_SCRIPT, FORECAST_LEDGER_READING_SCRIPT, FORECAST_PERIOD_WATERFALL_SCRIPT, FORECAST_RECOMMEND_SCRIPT, FORECAST_TRAJECTORY_SCRIPT, ENGINE_SPLIT } = require('./engine-scripts');
const { sourceText } = require('../test-source-text');

const ROOT = path.join(__dirname, '..', '..');
const FORECAST_SOURCE = path.join(ROOT, 'public', 'forecast.js');
const PAGE_PUBLICATION_SOURCE = path.join(ROOT, 'public', PAGE_PUBLICATION_SCRIPT);
const FORECAST_BILLS_SOURCE = path.join(ROOT, 'public', FORECAST_BILLS_SCRIPT);
const FORECAST_SAVINGS_SOURCE = path.join(ROOT, 'public', FORECAST_SAVINGS_SCRIPT);
const FORECAST_RECOMMEND_SOURCE = path.join(ROOT, 'public', FORECAST_RECOMMEND_SCRIPT);
const FORECAST_PERIOD_WATERFALL_SOURCE = path.join(ROOT, 'public', FORECAST_PERIOD_WATERFALL_SCRIPT);
const FORECAST_LEDGER_READING_SOURCE = path.join(ROOT, 'public', FORECAST_LEDGER_READING_SCRIPT);
const FORECAST_TRAJECTORY_SOURCE = path.join(ROOT, 'public', FORECAST_TRAJECTORY_SCRIPT);
const PROVIDER_OBSERVE_SOURCE = path.join(ROOT, 'scripts', 'provider-observe.js');
const PROVIDER_OBSERVE_BILLS_SOURCE = path.join(ROOT, 'scripts', 'provider-observe-bills.js');
const PROVIDER_OBSERVE_INCOME_SOURCE = path.join(ROOT, 'scripts', 'provider-observe-income.js');

// Read each time and return the logical source text: the raw UTF-8 bytes with
// checkout line endings normalized (B88, ../test-source-text.js). Every reader
// below flows through here, so declaration anchors ('\n  function '), closing
// anchors ('\n  }\n'), multiline factory anchors and the engine split marker all
// see LF on LF and CRLF checkouts alike. The normalization changes no line
// number. Each test still owns its source transformations and any mutant
// module compilation.
function readEngineSource(file) {
  return sourceText(fs.readFileSync(file, 'utf8'));
}

function readForecastSource(file = FORECAST_SOURCE) {
  return readEngineSource(file);
}

// The recommend module's text (A3 step 6c).
function readForecastRecommendSource() {
  return readEngineSource(FORECAST_RECOMMEND_SOURCE);
}

// The pay-period waterfall module's text (A3 step 6d).
function readForecastPeriodWaterfallSource() {
  return readEngineSource(FORECAST_PERIOD_WATERFALL_SOURCE);
}

// The engine text for probes that search or mutate recommend(), the plan-status group or the pay-period waterfall together
// with public/forecast.js: the waterfall module, the split marker, the recommend module, the marker, then forecast.js.
// runForecastSource (engine-scripts.js) and compileForecastEngineSource split it back.
function readForecastEngineSource() {
  return readForecastPeriodWaterfallSource() + ENGINE_SPLIT + readForecastRecommendSource() + ENGINE_SPLIT + readForecastSource();
}

function readForecastPagePublicationSource(file = PAGE_PUBLICATION_SOURCE) {
  return readEngineSource(file);
}

function readForecastBillsSource(file = FORECAST_BILLS_SOURCE) {
  return readEngineSource(file);
}

function readForecastSavingsSource() {
  return readEngineSource(FORECAST_SAVINGS_SOURCE);
}

// A3 step 6b: the ledger-reading functions moved out of forecast.js. A source check that names one of them reads
// the new module's text: the whole module, one function by name, or forecast.js with the module appended.
function readForecastLedgerReadingSource() {
  return readEngineSource(FORECAST_LEDGER_READING_SOURCE);
}

// Extract one top-level factory function by declaration and closing brace.
// The text is LF-normalized by readEngineSource (or by sourceText for text fed
// directly). An incomplete range (no closing brace) or an ambiguous name (two
// declarations) throws instead of returning a truncated or wrong body: on a
// CRLF checkout the old code read end === -1 as slice(start + 1, 3), an empty
// body that read as a clean function (#1927).
function extractFactoryFunction(source, name, ownerLabel) {
  const open = '\n  function ' + name + '(';
  const start = source.indexOf(open);
  if (start < 0) throw new Error(ownerLabel + ' has no function ' + name);
  if (source.indexOf(open, start + 1) >= 0) throw new Error(ownerLabel + ' has ambiguous function ' + name);
  // A top-level function of the factory closes on its own line at two-space indent.
  const end = source.indexOf('\n  }\n', start);
  if (end < 0) throw new Error(ownerLabel + ' has incomplete function ' + name);
  return source.slice(start + 1, end + 4);
}

function readForecastLedgerReadingFunction(name) {
  return extractFactoryFunction(readForecastLedgerReadingSource(), name, 'forecast-ledger-reading.js');
}

function readForecastWithLedgerReading() {
  return readForecastSource() + '\n' + readForecastLedgerReadingSource();
}

// A3 step 6e: baselineTrajectory, prepareBaselineTrajectoryWalk and projectDebts moved out of forecast.js. A source check that
// names one of them reads the new module's text: the whole module, one function by name, or forecast.js with it appended.
function readForecastTrajectorySource() {
  return readEngineSource(FORECAST_TRAJECTORY_SOURCE);
}

function readForecastTrajectoryFunction(name) {
  return extractFactoryFunction(readForecastTrajectorySource(), name, 'forecast-trajectory.js');
}

function readForecastWithTrajectory() {
  return readForecastSource() + '\n' + readForecastTrajectorySource();
}

function readForecastPageProbe() {
  return { forecast: readForecastSource(), publication: readForecastPagePublicationSource() };
}

// Keep each mutant in its owning module and continue to require exactly one
// anchor across the supplied sources. Some probes also edit a separate page script.
function replaceForecastPageProbeSource(sources, from, to, label) {
  if (typeof sources === 'string') {
    const parts = sources.split(from);
    if (parts.length !== 2) throw new Error('anchor not found exactly once: ' + label);
    return parts.join(to);
  }
  const matches = Object.entries(sources).filter(([, source]) => source.includes(from));
  if (matches.length !== 1) throw new Error('anchor not found in exactly one probe source: ' + label);
  const [[key, source]] = matches;
  return { ...sources, [key]: replaceForecastPageProbeSource(source, from, to, label) };
}

// Expose a private publication to a probe by routing it back through the
// factory and its consumer. The shipped public API is untouched.
function exposeForecastPageProbe(sources, name) {
  const replaced = replaceForecastPageProbeSource(sources,
    '  return {\n    paydayPairs, billPaidState,', '  return {\n    ' + name + ', paydayPairs, billPaidState,', 'probe factory export');
  return replaceForecastPageProbeSource(replaced,
    '  const {\n    billPaidState,', '  const {\n    ' + name + ', billPaidState,', 'probe factory binding');
}

function compileForecastProbeModule(source, filename, parent) {
  const probe = new Module(filename, parent);
  probe.filename = filename;
  probe.paths = Module._nodeModulePaths(path.dirname(filename));
  probe._compile(source, filename);
  return probe.exports;
}

// Compile engine text from readForecastEngineSource() (possibly patched in any piece) as CommonJS modules: the waterfall and
// recommend pieces are compiled on their own and handed to forecast.js through its require, so a patch in any piece takes
// effect. Text with one marker is recommend then forecast.js; text without a marker is public/forecast.js alone.
function compileForecastEngineSource(source, parent, filename = FORECAST_SOURCE) {
  const parts = source.split(ENGINE_SPLIT);
  const forecast = new Module(filename, parent);
  forecast.filename = filename;
  forecast.paths = Module._nodeModulePaths(path.dirname(filename));
  if (parts.length > 1) {
    const patched = {};
    if (parts.length === 3) patched['./forecast-period-waterfall'] = compileForecastProbeModule(parts[0], FORECAST_PERIOD_WATERFALL_SOURCE, parent);
    patched['./forecast-recommend'] = compileForecastProbeModule(parts[parts.length - 2], FORECAST_RECOMMEND_SOURCE, parent);
    const shippedRequire = forecast.require.bind(forecast);
    forecast.require = id => (id in patched ? patched[id] : shippedRequire(id));
    source = parts[parts.length - 1];
  }
  forecast._compile(source, filename);
  return forecast.exports;
}

function compileForecastPageProbe(sources, parent, name) {
  const modules = new Map([
    ['./forecast-page-publication', compileForecastProbeModule(sources.publication, PAGE_PUBLICATION_SOURCE, parent)],
  ]);
  if (sources.bills !== undefined) {
    modules.set('./forecast-bills', compileForecastProbeModule(sources.bills, FORECAST_BILLS_SOURCE, parent));
  }
  if (sources.savings !== undefined) {
    modules.set('./forecast-savings', compileForecastProbeModule(sources.savings, FORECAST_SAVINGS_SOURCE, parent));
  }

  const forecast = new Module(FORECAST_SOURCE, parent);
  forecast.filename = FORECAST_SOURCE;
  forecast.paths = Module._nodeModulePaths(path.dirname(FORECAST_SOURCE));
  const shippedRequire = forecast.require.bind(forecast);
  forecast.require = id => modules.has(id) ? modules.get(id) : shippedRequire(id);
  forecast._compile(sources.forecast, FORECAST_SOURCE.replace(/\.js$/, '-' + name + '.js'));
  return forecast.exports;
}

function readProviderObserveSource(file = PROVIDER_OBSERVE_SOURCE) {
  return readEngineSource(file);
}

// Whole-observer source guards cover all three modules. Executable probes read
// each file separately so it still compiles in its own module context.
function readProviderObserveSources() {
  return readProviderObserveSource() + readProviderObserveSource(PROVIDER_OBSERVE_BILLS_SOURCE)
    + readProviderObserveSource(PROVIDER_OBSERVE_INCOME_SOURCE);
}

module.exports = {
  extractFactoryFunction,
  readForecastTrajectorySource, readForecastTrajectoryFunction, readForecastWithTrajectory,
  readForecastSource, readForecastRecommendSource, readForecastPeriodWaterfallSource, readForecastEngineSource, readForecastPagePublicationSource, readForecastBillsSource, readForecastSavingsSource,
  readForecastLedgerReadingSource, readForecastLedgerReadingFunction, readForecastWithLedgerReading,
  readForecastPageProbe, replaceForecastPageProbeSource,
  exposeForecastPageProbe, compileForecastPageProbe, compileForecastEngineSource, readProviderObserveSource, readProviderObserveSources,
};
