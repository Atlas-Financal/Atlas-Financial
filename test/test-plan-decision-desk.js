'use strict';
/* The held saved-close view is a printer of archived figures. */
const fs = require('fs');
const path = require('path');
const { sourceText } = require('./test-source-text');

let failures = 0;
const ok = (cond, label, detail = '') => {
  if (!cond) {
    failures++;
    console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`);
  } else {
    console.log(`  PASS  ${label}${detail ? ' — ' + detail : ''}`);
  }
};
const read = file => sourceText(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));

console.log('=== Decision-desk authority boundaries ===');
{
  const drawingSrc = read('public/stack-waterfall.js');
  const print = /  function savedCloseHtml\([^]*?\n  \}/.exec(drawingSrc)?.[0];
  ok(!!print, 'the held saved close has a bounded formatter');
  const calls = [...(print || '').matchAll(/\bForecast\.([A-Za-z]+)\s*\(/g)].map(([, name]) => name).sort();
  ok(JSON.stringify(calls) === JSON.stringify(['calendarIncomeContribution', 'financialDate', 'incomeReceivedAmount']),
    'the formatter uses only the published receipt selectors and capture date formatting');
  ok(print && !/\.reduce\(|monthlyFromWeekly|projectDebts|fundingSequence/.test(print),
    'the formatter does not total, convert, or walk debts');
}

if (failures) {
  console.error(`\n${failures} CHECK(S) FAILED`);
  process.exit(1);
}
console.log('\nALL CHECKS PASSED');
