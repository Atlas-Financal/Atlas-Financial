'use strict';
// Publication asks Forecast up to five more times: what the period that ended last showed on its last reading (closed-period-display.js
// lastReading), what it shows while the bank has not decided its last rows (server-observation-memory.js waitingCashFigures), and the two
// figures of a reading that lost a purchase (evidenceStamp). The server answers nobody meanwhile. So a worker puts those questions to
// Forecast beforehand and writes down each with its answer. Publication still runs every function and every check itself, on the reading it
// publishes. It takes a written answer only for the very same question, to the last byte of the plan, the day and every input, and asks
// Forecast itself for any other: the figures a check compares are the ones Forecast gives to that question, whoever asked.
// Written answers last over one publication, and the save of its picture. None is kept for a later reading.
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
// What those who ask read of an answer: the running period, and each period that was asked for by its end.
function asked(plan, asOf, options) {
  const ends = options.waitingEstimateEnds || [];
  return { payPeriodViews: Forecast.recommend(plan, asOf, options).payPeriodViews
    .filter(view => view.role === 'active' || ends.includes(view.end))
    .map(({ role, start, end, budgetHold, budgetProgress, bills, stackSummary, cardWaitsUnread }) => ({ role, start, end, budgetHold, budgetProgress, bills, stackSummary,
      ...(cardWaitsUnread ? { cardWaitsUnread } : {}) })) }; // its figure cannot hold the card payments that are waited for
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
  let kept = new Map(), published = new Map();
  return Object.freeze({
    add(list) {
      if (kept.size > 20) kept = new Map(); // publications were refused meanwhile
      for (const [name, answer] of Array.isArray(list) ? list : []) kept.set(name, answer);
    },
    // A reading was published: its answers stay for the save of its picture, those of the one before it go.
    published() { published = kept; kept = new Map(); },
    recommend(plan, asOf, options) {
      const name = kept.size + published.size ? nameOf(plan, asOf, options) : null;
      return kept.get(name) || published.get(name) || asked(plan, asOf, options);
    },
  });
}
module.exports = { create, writer, asked };
