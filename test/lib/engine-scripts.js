'use strict';

// Preserve the browser load order. Some VM harnesses supply the chequing
// extension separately or only evaluate the two core modules.
const CARD_PERIOD_SCRIPT = 'forecast-card-period.js';
const FORECAST_SCRIPT = 'forecast.js';
const CHEQUING_SCRIPT = 'forecast-chequing.js';
const coreScripts = [CARD_PERIOD_SCRIPT, FORECAST_SCRIPT];
const ENGINE_SCRIPTS = Object.freeze([...coreScripts, CHEQUING_SCRIPT]);
const CORE_ENGINE_PATHS = Object.freeze(coreScripts.map(file => 'public/' + file));
const ENGINE_PATHS = Object.freeze(ENGINE_SCRIPTS.map(file => 'public/' + file));

module.exports = {
  CARD_PERIOD_SCRIPT,
  FORECAST_SCRIPT,
  CHEQUING_SCRIPT,
  ENGINE_SCRIPTS,
  CORE_ENGINE_PATHS,
  ENGINE_PATHS,
};
