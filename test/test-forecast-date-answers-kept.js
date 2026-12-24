'use strict';
// Forecast checks whether a text is a real day, and which household day it is, tens of thousands of times for a few hundred
// dates, and asks every schedule for the same span in every walk. Each answer is now kept by its text. Held here to a reference
// written for this test: every day of 15 years, impossible and malformed days, instants around midnight and both clock changes,
// inputs that are not text, a caller who changes the list it got, and more texts than the memory holds.
const assert = require('node:assert/strict');
const F = require('../public/forecast');
const pad = (n, w = 2) => String(n).padStart(w, '0');
const last = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
let checks = 0;
const same = (got, want, label) => { assert.deepEqual(got, want, label); checks++; };

// 1. Days. The reference builds the calendar; anything not in it is no day.
const real = new Set();
for (let y = 2019; y <= 2033; y++) for (let m = 1; m <= 12; m++) for (let d = 1; d <= last(y, m); d++) real.add(`${y}-${pad(m)}-${pad(d)}`);
for (let pass = 0; pass < 2; pass++) {
  for (let y = 2019; y <= 2033; y++) for (let m = 0; m <= 13; m++) for (let d = 0; d <= 32; d++) {
    const text = `${y}-${pad(m)}-${pad(d)}`;
    same(F.financialDate(text), real.has(text) ? text : null, text);
  }
  for (const text of ['', ' ', '2026-2-3', '2026-02-3', '26-02-03', '2026/02/03', '2026-02-03x', 'x2026-02-03', '2026-02-29', '2100-02-29', 'undefined', '__proto__', 'constructor']) same(F.financialDate(text), null, JSON.stringify(text));
  same(F.financialDate('2000-02-29'), '2000-02-29'); same(F.financialDate(' 2026-02-03 '), '2026-02-03', 'surrounding blanks, as before');
  // 2. Instants: Vancouver is 8 hours behind in winter, 7 in summer; the clocks changed on 2025-11-02 and 2026-03-08,
  // and the province has kept summer time since.
  for (const [instant, day] of [['2026-01-10T07:59:59Z', '2026-01-09'], ['2026-01-10T08:00:00Z', '2026-01-10'], ['2026-07-10T06:59:59.999Z', '2026-07-09'],
    ['2026-07-10T07:00:00Z', '2026-07-10'], ['2026-03-08T07:59:00Z', '2026-03-07'], ['2026-03-09T06:59:00Z', '2026-03-08'], ['2025-11-02T06:59:00Z', '2025-11-01'],
    ['2025-11-03T07:59:00Z', '2025-11-02'], ['2026-11-02T06:59:00Z', '2026-11-01'], ['2026-11-02T07:00:00Z', '2026-11-02'], ['2026-07-10T00:30:00+02:00', '2026-07-09'], ['2026-02-30T12:00:00Z', null], ['2026-07-10T25:00:00Z', null], ['2026-07-10 07:00:00Z', null]]) same(F.financialDate(instant), day, instant);
  // 3. Not text: worked out each time, never kept.
  let asked = 0; const changing = { toString() { asked++; return asked % 2 ? '2026-05-01' : '2026-05-02'; } };
  same([F.financialDate(changing), F.financialDate(changing)], ['2026-05-01', '2026-05-02'], 'an object is asked again');
  for (const value of [null, undefined, 0, 20260501, NaN, true, [], {}, new Date(NaN)]) same(F.financialDate(value), null, String(value));
}
// 4. Monthly schedules, with the short months, a first due day and spans that end before they start.
const reference = (day, from, to, firstDue) => { const out = []; for (let y = 2025; y <= 2028; y++) for (let m = 1; m <= 12; m++) { const date = `${y}-${pad(m)}-${pad(Math.min(day, last(y, m)))}`;
  if (date >= from && date <= to && (!firstDue || date >= firstDue)) out.push(date); } return out; };
for (let pass = 0; pass < 2; pass++) for (const day of [1, 15, 28, 29, 30, 31]) for (const from of ['2026-01-01', '2026-01-31', '2026-02-28', '2027-11-30']) for (const to of ['2026-01-31', '2026-12-31', '2028-02-29']) for (const firstDue of [undefined, null, '', '2026-06-30']) {
  const got = F.occurrences({ id: 'row', frequency: 'monthly', day, firstDue, amount: 1 }, from, to);
  same(got, reference(day, from, to, firstDue), [day, from, to, firstDue].join(' '));
  got.push('changed by its caller'); got[0] = 'changed'; // the next pass and the next question must not see this
  same(F.occurrences({ id: 'row', frequency: 'monthly', day, firstDue, amount: 1 }, from, to), reference(day, from, to, firstDue), 'after a caller changed its list');
}
// 5. The work is done once, and more texts than the memory holds still get right answers.
const { exec } = RegExp.prototype; let runs = 0;
RegExp.prototype.exec = function (text) { runs++; return exec.call(this, text); };
let repeated;
try { F.financialDate('2026-08-08'); const first = runs; for (let i = 0; i < 1000; i++) F.financialDate('2026-08-08'); repeated = runs - first; }
finally { RegExp.prototype.exec = exec; }
same(repeated, 0, 'a day asked 1,000 times more is not taken apart again');
for (let i = 0; i < 9000; i++) assert.equal(F.financialDate('no day ' + i), null);
for (const text of real) assert.equal(F.financialDate(text), text);
console.log(checks + ' date answers equal the reference: all checks passed');
