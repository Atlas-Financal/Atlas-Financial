'use strict';

const path = require('node:path');
const vm = require('node:vm');

// Preserve the browser load order. Some VM harnesses supply the chequing
// extension separately or only evaluate the core modules.
const CARD_PERIOD_SCRIPT = 'forecast-card-period.js';
const CARD_PURCHASE_MATCHING_SCRIPT = 'forecast-card-purchase-matching.js';
const FORECAST_SCRIPT = 'forecast.js';
const CHEQUING_SCRIPT = 'forecast-chequing.js';
const coreScripts = [CARD_PERIOD_SCRIPT, CARD_PURCHASE_MATCHING_SCRIPT, FORECAST_SCRIPT];
const ENGINE_SCRIPTS = Object.freeze([...coreScripts, CHEQUING_SCRIPT]);
const CORE_ENGINE_PATHS = Object.freeze(coreScripts.map(file => 'public/' + file));
const CORE_ENGINE_PATHS_BEFORE_MATCHER = Object.freeze(
  CORE_ENGINE_PATHS.filter(file => file !== 'public/' + CARD_PURCHASE_MATCHING_SCRIPT));
const ENGINE_PATHS = Object.freeze(ENGINE_SCRIPTS.map(file => 'public/' + file));
const MATCHER_SOURCE = path.join(__dirname, '..', '..', 'public', CARD_PURCHASE_MATCHING_SCRIPT);

// Source probes load the browser-side matcher in the same realm and retain
// their own Forecast text, mutations and VM options.
function runForecastSource(source, sandbox, options) {
  const { readForecastSource } = require('./engine-source');
  vm.runInNewContext(readForecastSource(MATCHER_SOURCE), sandbox, { filename: MATCHER_SOURCE });
  return vm.runInContext(source, sandbox, options);
}

module.exports = {
  CARD_PERIOD_SCRIPT,
  CARD_PURCHASE_MATCHING_SCRIPT,
  FORECAST_SCRIPT,
  CHEQUING_SCRIPT,
  ENGINE_SCRIPTS,
  CORE_ENGINE_PATHS,
  CORE_ENGINE_PATHS_BEFORE_MATCHER,
  ENGINE_PATHS,
  runForecastSource,
};
