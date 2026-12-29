'use strict';
// The other half of the cases of test-unpaid-minimum-rolls-over.js (#2719, OD-055), so that neither runs too long.
require('./test-unpaid-minimum-rolls-over').run('', [1, 2]).catch(error => { console.error(error.message); process.exitCode = 1; });
