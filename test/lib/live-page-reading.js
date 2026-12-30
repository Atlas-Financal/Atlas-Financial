'use strict';
// What today's Budget page prints, for suites whose page half was written for the old one: the Surplus, the bill rows, and every
// Budget line with the purchases its sheet lists. Read from the page as drawn; nothing is computed here.
// `p` is the acceptance harness's open page (test/acceptance/harness.js withBudget).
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
    return { surplus: flat(root.querySelector('.wf-slab .n')?.textContent), lines,
      bills: [...root.querySelectorAll('[data-stack-sheet^="bill:"]')].map(pieces) };
  });
  // "+$1,000" and "+$990.01" as the hand figures are written: "$1,000.00", "$990.01". '' when no figure is printed.
  const amount = /^([+\u2212-]?)(\$[\d,]+)(\.\d\d)?$/.exec(got.surplus);
  // Other spending last, as the old page had it.
  const lines = [...got.lines].sort((a, b) => (a.id === 'other-spending') - (b.id === 'other-spending'));
  return { surplus: amount ? (amount[1] === '+' ? '' : amount[1]) + amount[2] + (amount[3] || '.00') : '', bills: got.bills,
    household: lines.map(line => [line.text, ...line.purchases].join(' \u00b7 ')).join(' | ') };
}
module.exports = { readLivePage };
