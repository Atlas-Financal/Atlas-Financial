'use strict';
// The second third of the cases of test-unpaid-minimum-rolls-over.js (#2719, OD-055), so that none runs too long.
require('./test-unpaid-minimum-rolls-over').run('', [1, 3]).catch(error => { console.error(error.message); process.exitCode = 1; });
