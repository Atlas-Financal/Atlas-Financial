'use strict';
// KNOWN RED, real fault, reads LOW: a card in doubt keeps its earlier reading and date in memory, but the row prints $0 of its minimum (or
// $0 / $0) instead. public/forecast-page-publication.js coreFigures copies this reading's withheld figures over the dated ones.
// By hand (steps 2 and 3 of card-hold-retained-picture.js): Sep 19 Travel bought 60 and Mbna 33, nothing paid. Sep 20 both are in doubt, so
// their rows still read $0 / $60 and $0 / $33, and the heading with the clear card's 8 is $0 / $101.
const assert = require('node:assert/strict');
const { onCardHoldWorld } = require('./ledger-simulator/card-hold-retained-picture');
const lineOf = (view, id) => view.stackSummary.credit.lines.find(line => line.id === id);
module.exports.prove = () => onCardHoldWorld(async ({ fixture, fetch, fromClear, nativeGroup, baseRows, active, loadStackPage }) => {
  await fromClear();
  const data = await fetch(fixture([...nativeGroup('card', 7762000, 'twin-one', 71), ...nativeGroup('card2', 7763000, 'twin-two', 46), ...baseRows],
    610, undefined, '2026-09-20', true));
  const view = active(data);
  for (const id of ['travelvisa', 'mbna']) assert.equal(lineOf(view, id).cardActivityAsOf, '2026-09-19', 'the dated reading was kept');
  const page = await loadStackPage({ data, periods: { monthly: [] } });
  const printed = id => page.blockHtml('credit').split('data-stack-sheet="card:' + id + '"')[1].split('</li>')[0]
    .match(/aria-label="(?:Paid back|Total) \$[\d,.]+"/g).map(text => Number(text.match(/\$([\d,.]+)/)[1]));
  const heading = view.stackSummary.credit.totals.rowTotals;
  assert.deepEqual([printed('travelvisa'), printed('mbna'), [heading.paid, heading.total]], [[0, 60], [0, 33], [0, 101]],
    'a card in doubt prints its last reliable figure');
});
if (require.main === module) module.exports.prove().then(() => console.log('PASS'), error => { console.error(error); process.exitCode = 1; });
