'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const FORECAST_SOURCE = path.join(ROOT, 'public', 'forecast.js');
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

function readProviderObserveSource(file = PROVIDER_OBSERVE_SOURCE) {
  return readEngineSource(file);
}

// Whole-observer source guards cover all three modules. Executable probes read
// each file separately so it still compiles in its own module context.
function readProviderObserveSources() {
  return readProviderObserveSource() + readProviderObserveSource(PROVIDER_OBSERVE_BILLS_SOURCE)
    + readProviderObserveSource(PROVIDER_OBSERVE_INCOME_SOURCE);
}

module.exports = { readForecastSource, readProviderObserveSource, readProviderObserveSources };
