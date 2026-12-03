'use strict';
// An independent legacy locale oracle: reuse formatter objects, never results.
// The shared formatters in public/app.js (money2, fmtDate, fmtDateLong, fmtDateFull). The previous Budget page's own
// month and range formatters and pay-period selector renderers were deleted with it (C1 S7).
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
const f = vm.runInNewContext(source.slice(0, source.indexOf('// Household YYYY-MM-DD only.'))
  + '\n({money2,fmtDate,fmtDateLong,fmtDateFull})');
for (const value of [0, -0, 1.005, 1234567.89, -987654.32, '1200.40', null, undefined, NaN, Infinity, -Infinity]) {
  // Finite values keep the exact legacy cents; an unknown (null, undefined,
  // NaN, ±Infinity) prints Unknown, never $0.00 / $NaN / $∞ (#893).
  const expected = !Number.isFinite(Number(value)) || value === null ? 'Unknown'
    : (value < 0 ? '−$' : '$') + Math.abs(Number(value)).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  assert.equal(f.money2(value), expected);
}
for (const iso of ['2026-01-01', '2026-03-08', '2026-08-14', '2026-11-01', '2026-12-31', '2027-01-01', 'unavailable', '', null]) {
  for (const [name, options] of [['fmtDate', {day:'numeric',month:'short'}], ['fmtDateLong', {day:'numeric',month:'long'}], ['fmtDateFull', {day:'numeric',month:'long',year:'numeric'}]]) {
    assert.equal(f[name](iso), new Date(iso + 'T00:00:00').toLocaleDateString('en-CA', options));
  }
}
console.log('PASS selector locale formatting: exact legacy cents, signs, unknowns as Unknown, local dates, year boundaries and invalid dates');
