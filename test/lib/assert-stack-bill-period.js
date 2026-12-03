'use strict';

const assert = require('node:assert/strict');

const sources = {
  bills: 'stackSummary.bills.other',
  mortgage: 'stackSummary.bills.mortgage',
  credit: 'stackSummary.surplus.terms.credit',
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
    const parts = waterfall.split(`data-row="${row}"`);
    assert.equal(parts.length, 2, `one ${row} row`);
    // The Credit line also prints the total paid back before its deduction; this helper checks the
    // deduction, the term the Surplus takes.
    const cells = [...parts[1].split('data-row=')[0].matchAll(
      /<span class="n(?: [^"]*)?" data-source="([^"]+)"([^>]*)>([^<]*)<\/span>/g)]
      .filter(cell => cell[1] !== 'stackSummary.credit.totals.paidBack.amount');
    assert.equal(cells.length, 1, `one ${row} amount cell`);
    const [cell] = cells;
    // D3 (#2131): the Credit line's right side is the rows total. A shown dash holds it. The Surplus
    // term stays the caller's expected figure, published or withheld, and is not what the line prints.
    if (row === 'credit' && cell[1] === 'stackSummary.credit.totals.target.amount') {
      const term = view.stackSummary?.surplus?.terms?.credit
        ?? view.stackSummary?.surplus?.deductions?.credit
        ?? null;
      if (expected === null) assert.equal(term, null, 'credit deduction withheld by Forecast');
      else assert.equal(term, expected, 'credit deduction published to the cent');
      const total = view.stackSummary?.credit?.totals?.target?.amount;
      const held = /data-held="row-dash"/.test(cell[2]) || /data-unpublished="true"/.test(cell[2]);
      if (held || total == null) {
        assert.equal(cell[3], '', 'credit total withheld: the line shows no invented amount');
      } else {
        assert.ok(cell[3] === dollars(total, false, true) || cell[3] === dollars(total),
          `credit line shows the published card total (${cell[3]})`);
      }
      continue;
    }
    assert.equal(cell[1], source, `${row} source`);
    if (expected === null) {
      assert.ok(published == null, `${row} withheld by Forecast`);
      assert.match(cell[2], /data-unpublished="true"/, `${row} withheld on Stack`);
      assert.equal(cell[3], '', `${row} has no invented amount`);
    } else {
      assert.equal(published, expected, `${row} published to the cent`);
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
