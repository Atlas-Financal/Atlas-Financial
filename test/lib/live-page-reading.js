'use strict';
// What today's Budget page prints, for suites whose page half was written for the old one: the Surplus, the bill rows, and every
// Budget line with the purchases its sheet lists. Read from the page as drawn; nothing is computed here. The page prints the
// Surplus in whole dollars (owner, Dale, 2026-12-29, #2765): `surplus` is the amount the page was given, to the cent, and the
// print is held against it here.
// `p` is the acceptance harness's open page (test/acceptance/harness.js withBudget).
const assert = require('node:assert/strict');
const { printed } = require('./whole-dollars');
async function readLivePage(p) {
  const got = await p.page.evaluate(() => {
    const flat = text => String(text || '').replace(/\s+/g, ' ').trim();
    // The pieces of a row, with a space between them: "Invented water Paid Oct 12 $63", never "waterPaid".
    const pieces = el => { const out = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); while (walk.nextNode()) out.push(walk.currentNode.nodeValue); return flat(out.join(' ')); };
    const root = document.getElementById('stack-root');
    const lines = [...root.querySelectorAll('[data-stack-sheet^="budget:"]')].map(row => {
      const sheet = document.createElement('div');
      sheet.innerHTML = StackSheet.html(StackBlocks.context(), row.getAttribute('data-stack-sheet')) || '';
      return { id: row.getAttribute('data-stack-sheet').slice(7), text: pieces(row),
        purchases: [...sheet.querySelectorAll('.stack-sheet-tx li')].map(li => [...li.children].map(pieces).join(' ')) };
    });
    const cell = root.querySelector('.wf-slab .n'), key = root.querySelector('[data-stack-period][aria-pressed="true"]')?.dataset.stackPeriod;
    const view = StackBlocks.context().recommendation.payPeriodViews.find(row => row.start === key);
    return { surplus: flat(cell?.textContent), given: cell?.dataset.source.split('.').reduce((node, part) => node?.[part], view) ?? null, lines,
      bills: [...root.querySelectorAll('[data-stack-sheet^="bill:"]')].map(pieces) };
  });
  assert.equal(got.surplus, got.given === null ? '' : printed(got.given, true), 'the Surplus is printed in whole dollars from the amount the page was given');
  // 990.01 as the hand figures are written: "$990.01". '' when no figure is printed.
  const cents = got.given === null ? '' : (got.given < 0 ? '\u2212$' : '$') + Math.abs(got.given).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Other spending last, as the old page had it.
  const lines = [...got.lines].sort((a, b) => (a.id === 'other-spending') - (b.id === 'other-spending'));
  return { surplus: cents, bills: got.bills,
    household: lines.map(line => [line.text, ...line.purchases].join(' \u00b7 ')).join(' | ') };
}
module.exports = { readLivePage };
