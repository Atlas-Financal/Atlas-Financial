'use strict';
// The last third of the cases of test-unpaid-minimum-rolls-over.js (#2719, OD-055), so that none runs too long.
require('./test-unpaid-minimum-rolls-over').run('', [2, 3]).catch(error => { console.error(error.message); process.exitCode = 1; });
