'use strict';
// Around a payday publication asks Forecast up to five more times: what the period that ended last showed on its last reading
// (closed-period-display.js lastReading), and what it shows while the bank has not decided its last rows (server-observation-memory.js
// waitingCashFigures). The server answers nobody meanwhile. So a worker runs those same two functions beforehand and writes down each question
// it puts to Forecast with the answer. Publication still runs both functions itself, on the reading it publishes. It takes a written answer
// only for the very same question, to the last byte of the plan, the day and every input, and asks Forecast itself for any other.
// Written answers last until the next publication. Nothing else reads them, and no check does: these figures are shown, never saved as a close.
const { createHash } = require('node:crypto');
const Forecast = require('../public/forecast');

// JSON leaves out the difference between nothing and undefined, and between 0 and -0. Anything but plain data has no name.
function exact(_name, value) {
  if (value === undefined) return '\u0000undefined';
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? value : `\u0000${Object.is(value, -0) ? '-0' : value}`;
  if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') throw new Error('not-plain');
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const kind = Object.getPrototypeOf(value);
    if (kind !== null && Object.getPrototypeOf(kind) !== null) throw new Error('not-plain');
  }
  return value;
}
function nameOf(plan, asOf, options) {
  try { return createHash('sha256').update(JSON.stringify([plan, asOf, options], exact)).digest('base64'); } catch (_) { return null; }
}
// What the two functions read of an answer: the running period, and each period that was asked for by its end.
function asked(plan, asOf, options) {
  const ends = options.waitingEstimateEnds || [];
  return { payPeriodViews: Forecast.recommend(plan, asOf, options).payPeriodViews
    .filter(view => view.role === 'active' || ends.includes(view.end))
    .map(({ role, start, end, budgetHold, bills, stackSummary }) => ({ role, start, end, budgetHold, bills, stackSummary })) };
}

// In the worker: `recommend` answers, and `list` has what it was asked.
function writer() {
  const list = [];
  return { list, recommend(plan, asOf, options) {
    const name = nameOf(plan, asOf, options), answer = asked(plan, asOf, options);
    if (name) list.push([name, answer]);
    return answer;
  } };
}
// In the server.
function create() {
  let kept = new Map();
  return Object.freeze({
    add(list) {
      if (kept.size > 20) kept = new Map(); // publications were refused meanwhile
      for (const [name, answer] of Array.isArray(list) ? list : []) kept.set(name, answer);
    },
    clear() { kept = new Map(); },
    recommend(plan, asOf, options) {
      return kept.size && kept.get(nameOf(plan, asOf, options)) || asked(plan, asOf, options);
    },
  });
}
module.exports = { create, writer, asked };
