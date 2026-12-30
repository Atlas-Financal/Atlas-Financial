'use strict';
// What the top of the Budget page prints for an amount (owner, Dale, 2026-12-29): whole dollars, half away from zero, $0 without a
// sign. Worked out here by hand, not with the page's own formatter, so that a test can compare the two. A test that checks a figure
// keeps the published amount, to the cent, and asks here only how that amount has to be printed.
const assert = require('node:assert/strict');
const wholeCents = cents => Math.sign(cents) * Math.floor((Math.abs(cents) + 50) / 100) * 100 || 0;
const whole = amount => wholeCents(Math.round(amount * 100)) / 100;
// '+$1,016' for 1015.5 with a sign, '\u2212$3' for -2.5, '$0' for -0.31.
const printed = (amount, signed = false) => {
  const dollars = whole(amount);
  return (dollars < 0 ? '\u2212' : signed && dollars > 0 ? '+' : '') + '$' + Math.abs(dollars).toLocaleString('en-CA');
};
// How a head or the top card prints the pair a card's own row prints to the cent: '$116.60 / $80' becomes '$117 / $80'. Where the
// two sides differ but round to the same dollar they keep their cents: '$41.70 / $42' stays.
const number = side => (side === '\u2014' ? null : Number(side.replace(/[$,]/g, '')));
function pairInDollars(pair) {
  const sides = pair.split(' / '), amounts = sides.map(number);
  if (!amounts.includes(null) && amounts[0] !== amounts[1] && whole(amounts[0]) === whole(amounts[1])) return pair;
  return amounts.map(amount => (amount === null ? '\u2014' : printed(amount))).join(' / ');
}
// The published amounts behind the printed cells of the top card, by their data-source, each checked against its print.
function amountsBehind(html, view) {
  const amounts = {};
  for (const [, source, text] of html.matchAll(/<span class="n(?: [^"]*)?" data-source="([^"]+)">([^<]*)<\/span>/g)) {
    const amount = source.split('.').reduce((node, key) => node?.[key], view);
    assert.equal(typeof amount, 'number', source + ' is published');
    // Only the Surplus carries a plus.
    assert.equal(text, printed(amount, source === 'stackSummary.surplus.amount'), `${source}: ${amount}`);
    amounts[source] = amount;
  }
  return amounts;
}
module.exports = { whole, wholeCents, printed, pairInDollars, amountsBehind };
