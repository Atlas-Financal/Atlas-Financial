'use strict';
/* Forecast.planPhases(...).risks[].id is the producer list every risk
 * wording surface consumes. This suite pins the Forecast side directly:
 * planPhases pushes risks, and every pushed risk names its ids as string
 * literals, so a consumer can rely on the emitted id set. The classic
 * page's RISK_WHAT / RISK_CHANGE wording tables retire with that page;
 * their parity checks are dropped, the Forecast assertions are unchanged.
 *
 * Source only; no page is loaded.
 *   node test/test-risk-text-parity.js
 */
const assert = require('node:assert/strict');
const { readForecastEngineSource } = require('./lib/engine-source');

let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };

// 1. Forecast's risk ids, read from planPhases' source: every quoted string
// on the `id:` line of each risks.push({...}) in that function.
const fcSrc = readForecastEngineSource();
const start = fcSrc.indexOf('function planPhases(');
check(start >= 0, 'Forecast has planPhases');
const end = fcSrc.indexOf('\n  function ', start + 1);
const phasesSrc = fcSrc.slice(start, end);
const pushes = phasesSrc.split('risks.push({').slice(1);
check(pushes.length >= 1, 'planPhases pushes risks');
const forecastIds = new Set();
for (const block of pushes) {
  const idLine = /\n\s*id: ([^\n]*)/.exec(block);
  check(idLine, 'each pushed risk names its id');
  const ids = [...idLine[1].matchAll(/'([A-Za-z][A-Za-z0-9]*)'/g)].map(m => m[1]);
  check(ids.length >= 1, `the id expression "${idLine[1].trim()}" names its ids as literals`);
  ids.forEach(id => forecastIds.add(id));
}

console.log(`risk text parity: ${checks} checks passed (${forecastIds.size} risk ids: ${[...forecastIds].join(', ')})`);
process.exit(0);
