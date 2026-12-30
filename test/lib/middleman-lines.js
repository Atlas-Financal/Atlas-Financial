'use strict';
// The purchase lines of Amazon and PayPal (#2739), and what each must print. Shared by the Budget list and the card list tests.
const assert = require('node:assert/strict');
// A line's name as it is seen, as a screen reader says it, and as another part of the page takes it (without decoration).
function names(html) {
  return [...html.matchAll(/<span class="stack-sheet-txl">(.*?)<\/span><span class="stack-sheet-txa/g)].map(([, name]) => ({
    seen: name.replace(/<[^>]*>/g, '').replace(/\u00a0/g, ' '), said: (name.match(/aria-label="([^"]*, [^"]*)"/) || [])[1] || null,
    taken: name.replace(/<span aria-hidden="true">.*?<\/span>/g, '').replace(/<[^>]*>/g, '') }));
}
const MIDDLEMEN = [['Amazon', 'Amazon *'], ['AMZN Mktp CA', 'Amazon *'], ['AMZN Mktp CA*2K4RT9', 'Amazon *'], ['Amazon.ca', 'Amazon *'], ['PAYPAL', 'PayPal *'], ['PAYPAL MSP', 'PayPal *'],
  ['Amazon Prime', 'Amazon Prime'], ['Amazonia Coffee', 'Amazonia Coffee'], ['PAYPAL *INVENTED WORKSHOP', 'PAYPAL *INVENTED WORKSHOP'], ['Invented Grocer', 'Invented Grocer'],
  ['Amazon', 'Garden Hose', 'item: Garden Hose'], ['PAYPAL MSP', 'Corner Books', 'PayPal: Corner Books'], ['PAYPAL', 'Amazon', 'item: Amazon']];
// 10, 11, 12 ... dollars, in that order: the amount names the row.
function checkMiddlemen(html, where) {
  const amounts = [...html.matchAll(/stack-sheet-txa stack-n">([^<]*)</g)].map(m => m[1].replace('.00', '')), shown = names(html);
  for (const [i, [payee, want]] of MIDDLEMEN.entries()) {
    const star = want.endsWith(' *'), plain = star ? want.slice(0, -2) : want;
    assert.deepEqual(shown[amounts.indexOf('$' + (10 + i))], { seen: want, said: star ? plain + ', item not known' : null, taken: plain }, where + ' ' + payee);
  }
  assert.equal(shown.filter(name => name.seen.endsWith(' *')).length, 6, where + ': nothing else, no refund');
  assert.doesNotMatch(html, /title=/, 'no tooltip');
}
module.exports = { MIDDLEMEN, checkMiddlemen };
