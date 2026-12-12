'use strict';

const assert = require('node:assert/strict');
const Memory = require('../../scripts/server-observation-memory');
const { reading } = require('./savings-contract-fixture');
const { twin } = require('./savings-pending-counts');
const { walk } = require('../lib/served-visibility');

// Rule 5. Change only the tag on the same pending row. Its replacement posts
// with a new id on day 3, and the old pending copy disappears on day 4.
async function proveSavingsTaggedTransaction() {
  const memory = Memory.create();
  const event = twin({ pendingWhen: 2, postedWhen: 3, until: 4 });
  for (const [day, tagged, date, copies] of [[2, false, '', 1], [2, true, 'Oct 11', 1],
    [3, true, 'Oct 12', 2], [4, true, 'Oct 12', 1]]) {
    const { goal } = await reading({ day, event, memory, edit(input) {
      const rows = input.payload.transactions.filter(tx => tx.tag_ids?.includes(72102));
      assert.equal(rows.length, copies, 'the source actually contains the pending/posting overlap');
      for (const tx of rows) {
        tx.payee = tx.original_name = 'Invented supplier';
        if (!tagged) tx.tag_ids = [];
      }
    } });
    const target = goal('loom'), other = goal('kite');
    assert.equal(other.terms.Spent, '$0');
    assert.doesNotMatch(other.sheet, /Invented supplier/);
    assert.equal(target.terms.Spent, tagged ? '$28.99' : '$0');
    const lines = [...target.sheet.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(match => walk(match[1]).text);
    assert.deepEqual(lines, tagged ? [date + ' | Invented supplier | $28.99'] : [],
      'only a tagged transaction appears, once, with the posted date winning');
  }
}

module.exports = { proveSavingsTaggedTransaction };
