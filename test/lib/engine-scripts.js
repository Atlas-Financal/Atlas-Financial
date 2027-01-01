'use strict';

const path = require('node:path');
const vm = require('node:vm');

// Preserve the browser load order. Some VM harnesses supply the chequing
// extension separately or only evaluate the core modules.
const CARD_PERIOD_SCRIPT = 'forecast-card-period.js';
const CARD_PURCHASE_MATCHING_SCRIPT = 'forecast-card-purchase-matching.js';
// WIP-27 switch: the display-figure arithmetic module (index.html loads it after card-purchase-matching, before page-publication).
const CORE_FIGURES_SCRIPT = 'forecast-core-figures.js';
const PAGE_PUBLICATION_SCRIPT = 'forecast-page-publication.js';
const FORECAST_BILLS_SCRIPT = 'forecast-bills.js';
const FORECAST_LEDGER_READING_SCRIPT = 'forecast-ledger-reading.js';
const FORECAST_SAVINGS_SCRIPT = 'forecast-savings.js';
const FORECAST_REGISTRY_SCRIPT = 'forecast-registry.js';
const FORECAST_BUDGET_INPUTS_SCRIPT = 'forecast-budget-inputs.js';
const FORECAST_PERIOD_WATERFALL_SCRIPT = 'forecast-period-waterfall.js';
const FORECAST_CARD_RULE_SCRIPT = 'forecast-card-rule.js';
const FORECAST_RECOMMEND_SCRIPT = 'forecast-recommend.js';
const FORECAST_TRAJECTORY_SCRIPT = 'forecast-trajectory.js';
const FORECAST_SCRIPT = 'forecast.js';
const CHEQUING_SCRIPT = 'forecast-chequing.js';
const coreScripts = [
  FORECAST_REGISTRY_SCRIPT, CARD_PERIOD_SCRIPT, CARD_PURCHASE_MATCHING_SCRIPT, CORE_FIGURES_SCRIPT, PAGE_PUBLICATION_SCRIPT,
  FORECAST_BILLS_SCRIPT, FORECAST_LEDGER_READING_SCRIPT, FORECAST_SAVINGS_SCRIPT, FORECAST_BUDGET_INPUTS_SCRIPT, FORECAST_PERIOD_WATERFALL_SCRIPT, FORECAST_CARD_RULE_SCRIPT, FORECAST_RECOMMEND_SCRIPT, FORECAST_TRAJECTORY_SCRIPT, FORECAST_SCRIPT,
];
const ENGINE_SCRIPTS = Object.freeze([...coreScripts, CHEQUING_SCRIPT]);
const CORE_ENGINE_PATHS = Object.freeze(coreScripts.map(file => 'public/' + file));
const CORE_ENGINE_PATHS_BEFORE_MATCHER = Object.freeze([CARD_PERIOD_SCRIPT, FORECAST_SCRIPT].map(file => 'public/' + file));
const ENGINE_PATHS = Object.freeze(ENGINE_SCRIPTS.map(file => 'public/' + file));
const PROBE_DEPENDENCIES = [
  FORECAST_REGISTRY_SCRIPT, FORECAST_BUDGET_INPUTS_SCRIPT, FORECAST_PERIOD_WATERFALL_SCRIPT, FORECAST_CARD_RULE_SCRIPT, FORECAST_RECOMMEND_SCRIPT, FORECAST_TRAJECTORY_SCRIPT, CARD_PURCHASE_MATCHING_SCRIPT, CORE_FIGURES_SCRIPT, PAGE_PUBLICATION_SCRIPT, FORECAST_BILLS_SCRIPT,
  FORECAST_LEDGER_READING_SCRIPT, FORECAST_SAVINGS_SCRIPT,
];

// The engine text a source probe reads (A3 steps 6c and 6d): the pay-period waterfall module, this marker, the recommend
// module, this marker, then public/forecast.js, so an anchor is unique across the engine and a mutation lands in whichever
// file owns the code. runForecastSource splits it back.
const ENGINE_SPLIT = '\n/*__atlas_engine_split__: public/forecast.js follows__*/\n';

// REGR1-B proposal (test setup only): forecast-core-figures.js's wrapper exports to `module` whenever one is present, while
// forecast-page-publication.js reads it from the global unless `require` is also present. A probe sandbox that carries a
// `module` but no `require` (a browser has neither) would hide the calculator from page publication, so run that one
// script as the browser does: with no `module` in scope.
function runDependency(text, sandbox, filename, name) {
  if (name !== CORE_FIGURES_SCRIPT || !Object.prototype.hasOwnProperty.call(sandbox, 'module') || typeof sandbox.require === 'function') {
    vm.runInContext(text, sandbox, { filename }); return;
  }
  const held = sandbox.module;
  delete sandbox.module;
  try { vm.runInContext(text, sandbox, { filename }); } finally { sandbox.module = held; }
}

// Source probes load the extracted factories in the same realm and retain
// their own Forecast text, mutations and VM options. `source` is public/forecast.js text, or the engine text above
// (the recommend module's text, ENGINE_SPLIT, then forecast.js text).
function runForecastSource(source, sandbox, options) {
  const { readForecastSource } = require('./engine-source');
  vm.createContext(sandbox);
  // Engine text is waterfall, recommend, then forecast.js (three pieces), or recommend then forecast.js (two).
  let waterfall = null, recommend = null;
  const parts = source.split(ENGINE_SPLIT);
  if (parts.length === 3) { [waterfall, recommend, source] = parts; } else if (parts.length === 2) { [recommend, source] = parts; }
  for (const name of PROBE_DEPENDENCIES) {
    const filename = path.join(__dirname, '..', '..', 'public', name);
    const text = name === FORECAST_PERIOD_WATERFALL_SCRIPT && waterfall !== null ? waterfall
      : name === FORECAST_RECOMMEND_SCRIPT && recommend !== null ? recommend : readForecastSource(filename);
    runDependency(text, sandbox, filename, name);
  }
  return vm.runInContext(source, sandbox, options);
}

// A3 step 6e: like runForecastSource, but the supplied text is public/forecast-trajectory.js (a mutant of the moved code);
// the other dependencies and public/forecast.js load from disk.
function runForecastTrajectorySource(trajectorySource, sandbox, options) {
  const { readForecastSource } = require('./engine-source');
  vm.createContext(sandbox);
  for (const name of PROBE_DEPENDENCIES) {
    const filename = path.join(__dirname, '..', '..', 'public', name);
    runDependency(name === FORECAST_TRAJECTORY_SCRIPT ? trajectorySource : readForecastSource(filename), sandbox, filename, name);
  }
  const forecast = path.join(__dirname, '..', '..', 'public', FORECAST_SCRIPT);
  return vm.runInContext(readForecastSource(forecast), sandbox, { ...options, filename: (options && options.filename) || forecast });
}

module.exports = {
  CARD_PERIOD_SCRIPT,
  CARD_PURCHASE_MATCHING_SCRIPT,
  CORE_FIGURES_SCRIPT,
  PAGE_PUBLICATION_SCRIPT,
  FORECAST_BILLS_SCRIPT,
  FORECAST_LEDGER_READING_SCRIPT,
  FORECAST_SAVINGS_SCRIPT,
  FORECAST_REGISTRY_SCRIPT,
  FORECAST_BUDGET_INPUTS_SCRIPT,
  FORECAST_PERIOD_WATERFALL_SCRIPT, FORECAST_RECOMMEND_SCRIPT,
  FORECAST_TRAJECTORY_SCRIPT,
  FORECAST_SCRIPT,
  CHEQUING_SCRIPT,
  ENGINE_SCRIPTS,
  CORE_ENGINE_PATHS,
  CORE_ENGINE_PATHS_BEFORE_MATCHER,
  ENGINE_PATHS,
  ENGINE_SPLIT,
  runForecastSource,
  runForecastTrajectorySource,
};
