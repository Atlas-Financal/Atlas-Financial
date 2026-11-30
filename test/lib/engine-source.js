'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { PAGE_PUBLICATION_SCRIPT } = require('./engine-scripts');

const ROOT = path.join(__dirname, '..', '..');
const FORECAST_SOURCE = path.join(ROOT, 'public', 'forecast.js');
const PAGE_PUBLICATION_SOURCE = path.join(ROOT, 'public', PAGE_PUBLICATION_SCRIPT);
const PROVIDER_OBSERVE_SOURCE = path.join(ROOT, 'scripts', 'provider-observe.js');
const PROVIDER_OBSERVE_BILLS_SOURCE = path.join(ROOT, 'scripts', 'provider-observe-bills.js');
const PROVIDER_OBSERVE_INCOME_SOURCE = path.join(ROOT, 'scripts', 'provider-observe-income.js');

// Read each time and return the raw UTF-8 text. Each test owns its newline
// handling, source transformations, and any mutant module compilation.
function readEngineSource(file) {
  return fs.readFileSync(file, 'utf8');
}

function readForecastSource(file = FORECAST_SOURCE) {
  return readEngineSource(file);
}

function readForecastPagePublicationSource(file = PAGE_PUBLICATION_SOURCE) {
  return readEngineSource(file);
}

function readForecastPageProbe() {
  return { forecast: readForecastSource(), publication: readForecastPagePublicationSource() };
}

// Keep each mutant in its owning module and continue to require exactly one
// anchor across the two sources. Some probes also edit a separate page script.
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
    '  return {\n    billPaidState,', '  return {\n    ' + name + ', billPaidState,', 'probe factory export');
  return replaceForecastPageProbeSource(replaced,
    '  const {\n    billPaidState,', '  const {\n    ' + name + ', billPaidState,', 'probe factory binding');
}

function compileForecastPageProbe(sources, parent, name) {
  const publication = new Module(PAGE_PUBLICATION_SOURCE, parent);
  publication.filename = PAGE_PUBLICATION_SOURCE;
  publication.paths = Module._nodeModulePaths(path.dirname(PAGE_PUBLICATION_SOURCE));
  publication._compile(sources.publication, PAGE_PUBLICATION_SOURCE);

  const forecast = new Module(FORECAST_SOURCE, parent);
  forecast.filename = FORECAST_SOURCE;
  forecast.paths = Module._nodeModulePaths(path.dirname(FORECAST_SOURCE));
  const shippedRequire = forecast.require.bind(forecast);
  forecast.require = id => id === './forecast-page-publication' ? publication.exports : shippedRequire(id);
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
  readForecastSource, readForecastPagePublicationSource, readForecastPageProbe, replaceForecastPageProbeSource,
  exposeForecastPageProbe, compileForecastPageProbe, readProviderObserveSource, readProviderObserveSources,
};
