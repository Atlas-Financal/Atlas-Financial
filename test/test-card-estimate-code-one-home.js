'use strict';
/* KNOWN RED (D782), a real fault, fix before January 15, 2027. Not run by the required check.
 *
 * One check, moved unchanged from test/test-card-estimate-as-of-date.js. The code words for why a card figure is an estimate are written once,
 * in public/forecast.js, so that a page file never keeps a copy of its own. The Credit list's sheet does (public/stack-credit.js, sheetHtml):
 * it looks for 'card-payment-destination-unconfirmed' to print a dash beside a return that names no card. No figure is wrong: the word is the
 * same in both places today. Should it ever change in one of them, that dash would become a figure.
 *
 * When it is green, take the exception out of that file and delete this one.
 *
 * `node test/test-card-estimate-code-one-home.js` */
const { pageScripts } = require('./lib/page-scripts');

const f = 'public/stack-credit.js', basis = 'card-payment-destination-unconfirmed';
const { source: src } = pageScripts().find(script => script.file === f);
const pass = !src.includes(`'${basis}'`);
console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${f} keeps no copy of the ${basis} code`);
if (!pass) process.exit(1);
