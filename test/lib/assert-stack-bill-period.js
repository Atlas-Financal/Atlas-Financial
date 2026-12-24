'use strict';

const assert = require('node:assert/strict');

const sources = {
  bills: 'stackSummary.bills.other',
  mortgage: 'stackSummary.bills.mortgage',
  // The published planned total; what the page prints for it is checked by period below (rule R29).
  credit: 'stackSummary.credit.totals.minimumsDue',
  surplus: 'stackSummary.surplus.amount',
};

function dollars(amount, signed = false, exact = false) {
  const shown = exact ? Math.abs(amount) : Math.round(Math.abs(amount));
  const sign = shown && amount < 0 ? '−' : shown && signed ? '+' : '';
  const digits = Number.isInteger(shown) ? 0 : 2;
  return sign + '$' + shown.toLocaleString('en-CA', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

// Each expected occurrence is a bill from the invented input together with its
// independently assigned calendar date. The roster must contain it exactly once.
function assertStackBillPeriod(page, start, figures, occurrences) {
  assert.equal(page.status(), 'rendered', 'Stack mounted');
  assert.equal(page.selectPeriod(start), start, 'selected period chip');
  const view = page.context().recommendation.payPeriodViews.find(v => v.start === start);
  const waterfall = page.blockHtml('waterfall');
  assert.ok(waterfall.includes(`data-period="${start}"`), 'waterfall redrew for selected period');
  for (const [row, expected] of Object.entries(figures)) {
    const source = sources[row];
    const published = source.split('.').reduce((node, key) => node?.[key], view);
    // The Credit total is a figure object; every other source resolves to a raw amount.
    const publishedAmount = row === 'credit' ? published?.amount : published;
    const parts = waterfall.split(`data-row="${row}"`);
    assert.equal(parts.length, 2, `one ${row} row`);
    // rule R29 (C8, clarification 3): the selected period that holds today prints Credit as paid / total, the sums of its
    // rows (credit.totals.rowTotals); any other period prints the Credit deduction on its own. R31: an unknown row
    // counts 0 in the pair, never a dash, so a withheld target is checked at the published figure and in the Surplus row.
    const block = parts[1].split('data-row=')[0];
    const rowTotals = row === 'credit' ? view.stackSummary.credit.totals.rowTotals : null;
    // Rule R29: the pair belongs to the current, not yet closed period only, the page's own condition (public/stack-waterfall.js).
    if (row === 'credit') assert.equal(!!rowTotals, view.role === 'active' && !view.capturedClose, 'credit pair only for the current open period');
    if (rowTotals) {
      const pair = [...block.matchAll(/<span class="wf-of"><span class="n">([^<]*)<\/span> \/ <span class="n">([^<]*)<\/span><\/span>/g)];
      assert.equal(pair.length, 1, 'one credit pair');
      assert.doesNotMatch(block, /<span class="n[^>]*data-source=/, 'no other credit amount');
      assert.equal(rowTotals.total, expected === null ? 0 : expected, 'credit rows add up to the period target');
      assert.deepEqual(pair[0].slice(1), [dollars(rowTotals.paid, false, true), dollars(rowTotals.total, false, true)], 'credit displayed pair');
      if (expected === null) assert.ok(publishedAmount == null, 'credit withheld by Forecast');
      else assert.equal(publishedAmount, expected, 'credit published to the cent');
      continue;
    }
    const cells = [...block.matchAll(
      /<span class="n(?: [^"]*)?" data-source="([^"]+)"([^>]*)>([^<]*)<\/span>/g)];
    assert.equal(cells.length, 1, `one ${row} amount cell`);
    const [cell] = cells;
    assert.equal(cell[1], row === 'credit' ? 'stackSummary.surplus.terms.credit' : source, `${row} source`);
    if (expected === null) {
      assert.ok(publishedAmount == null, `${row} withheld by Forecast`);
      assert.match(cell[2], /data-unpublished="true"/, `${row} withheld on Stack`);
      assert.equal(cell[3], '', `${row} has no invented amount`);
    } else {
      assert.equal(publishedAmount, expected, `${row} published to the cent`);
      assert.doesNotMatch(cell[2], /data-unpublished/, `${row} available`);
      assert.equal(cell[3], dollars(expected, row === 'surplus', true), `${row} displayed amount`);
    }
  }

  const card = /<details\b[^>]*data-stack-card="bills"[^>]*>[\s\S]*?<\/details>/.exec(page.blockHtml('cards'));
  assert.ok(card, 'selected Bills card');
  const rows = [...card[0].matchAll(/<li\b[^>]*>[\s\S]*?<\/li>/g)].map(([html]) => {
    const key = /data-stack-sheet="bill:([^"]+)"/.exec(html);
    assert.ok(key, 'bill occurrence is reachable');
    return { key: key[1], html };
  });
  const keys = occurrences.map(([bill, date]) => `${bill.id}@${date}`);
  assert.deepEqual(rows.map(r => r.key).sort(), keys.slice().sort(), 'selected bill occurrences');
  for (const [index, [bill]] of occurrences.entries()) {
    const { html } = rows.find(r => r.key === keys[index]);
    assert.equal(/class="sc-n">([^<]*)</.exec(html)?.[1], bill.label, 'bill name');
    assert.equal(/class="sc-a(?: [^"]*)?"[^>]*>([^<]*)</.exec(html)?.[1], dollars(bill.amount), 'bill amount');
  }
}

module.exports = { assertStackBillPeriod };
