'use strict';

const assert = require('node:assert/strict');
const { sourceText } = require('../test-source-text');
const { readForecastSource, readForecastPeriodWaterfallSource } = require('./engine-source');

function unique(source, expression, label) {
  const matches = [...sourceText(source).matchAll(expression)];
  assert.equal(matches.length, 1, 'expected one ' + label);
  return matches[0][0];
}

const calendarCall = 'paydayCyclePlanned(cat, windowStart, plan)';
function requireCalendarCall(source) {
  const declaration = unique(source, /^  function calendarHouseholdBudget\([^\n]+\) \{\n(?:(?!^  function )[\s\S])*?^  \}$/gm,
    'calendarHouseholdBudget declaration');
  assert.ok(declaration.includes(calendarCall), 'calendarHouseholdBudget must call paydayCyclePlanned at windowStart');
  return declaration;
}

function checkCalendarBudgetSource() {
  const facade = readForecastSource();
  const calendarIds = unique(facade, /^  const CALENDAR_PERIOD_BUDGET_IDS = \[[^\]]*\];/gm, 'calendar budget list');
  const glanceIds = unique(facade, /^  const DEFAULT_VIEW_BUDGET_IDS = \[[^\]]*\];/gm, 'glance budget list');
  assert.doesNotMatch(calendarIds, /'other-spend'|'other-spending'/);
  assert.doesNotMatch(glanceIds, /'other-spend'/);

  const waterfall = sourceText(readForecastPeriodWaterfallSource());
  const declaration = requireCalendarCall(waterfall);
  const mutant = declaration.replace(calendarCall, '0');
  assert.throws(() => requireCalendarCall(waterfall.replace(declaration, () => mutant)), {
    name: 'AssertionError', message: 'calendarHouseholdBudget must call paydayCyclePlanned at windowStart',
  });
}

module.exports = { checkCalendarBudgetSource };
